import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import { readNativeApi } from "../rpc/nativeApi";
import { getSshHostTrustChallenge, type SshAuthMode } from "./ssh";
import { getSshProxyApprovalChallenge } from "./ssh.proxyApproval";

/** Shared by project setup, folder browsing and reconnect authentication. */
export async function submitSshAuthentication(input: {
  executionTargetId: string;
  mode: SshAuthMode;
  promptLabel: string;
  /** The prompt's structured details (the host-key or command challenge), when sent. */
  promptDetails?: SshErrorDetails | null;
  secret: string;
}): Promise<void> {
  const api = readNativeApi();
  if (!api) throw new Error("Native API not found.");
  const { executionTargetId, mode, secret } = input;
  if (mode === "host-trust") {
    const challenge = getSshHostTrustChallenge(input.promptLabel, input.promptDetails);
    if (!challenge) throw new Error("SSH host confirmation was lost. Retry the connection.");
    await api.server.trustSshHost({ executionTargetId, challengeId: challenge.challengeId });
  } else if (mode === "proxy-command") {
    const challenge = getSshProxyApprovalChallenge(input.promptLabel, input.promptDetails);
    if (!challenge) throw new Error("SSH command approval was lost. Retry the connection.");
    await api.server.approveSshProxyCommand({
      executionTargetId,
      challengeId: challenge.challengeId,
    });
  } else if (mode === "password") {
    await api.server.unlockSshPassword({ executionTargetId, password: secret });
  } else {
    await api.server.unlockSshKey({ executionTargetId, passphrase: secret });
  }
}

/** Owner-held host-key challenges a dismissed prompt gives back (each is single use). */
const CANCELABLE_HOST_TRUST_CHALLENGES = ["rust-owner:", "rust-dev-jump:"] as const;

/**
 * A dismissed host-trust prompt gives its owner challenge back, so it cannot be approved later.
 * Best effort: a challenge already used or expired is ignored. Shared by both prompt hosts.
 */
export function cancelSshHostTrust(input: {
  executionTargetId: string;
  mode: SshAuthMode | null;
  promptLabel: string;
  promptDetails?: SshErrorDetails | null;
}): void {
  if (input.mode !== "host-trust") return;
  const challenge = getSshHostTrustChallenge(input.promptLabel, input.promptDetails);
  if (!CANCELABLE_HOST_TRUST_CHALLENGES.some((prefix) => challenge?.challengeId.startsWith(prefix)))
    return;
  void readNativeApi()
    ?.server.trustSshHost({
      executionTargetId: input.executionTargetId,
      challengeId: challenge!.challengeId,
      cancel: true,
    })
    .catch(() => undefined);
}
