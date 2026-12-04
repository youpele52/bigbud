import type { SshHostTrustChallenge } from "@bigbud/contracts/server/server.sshHostTrust";

import { isSshExecutionTargetId } from "../sidebar/Sidebar.remoteWorkspaces.logic";
import {
  describeSshTarget,
  formatSshDestination,
  formatSshJumpLeg,
  parseKnownHostName,
  type SshTargetDescriptor,
} from "./SshTargetLine.logic";

/**
 * The destination this key belongs to: the prompt's target with the host (and port) the owner
 * presented the key for, plus the route's jump hosts. A jump leg keeps the destination line. A
 * direct target's challenge names the internal execution target id as its host; that is never
 * shown, so the prompt's target (or the id described as `user@host[:port]`) stays as it is.
 */
export function trustTarget(
  target: SshTargetDescriptor | null,
  challenge: SshHostTrustChallenge,
): { target: SshTargetDescriptor; jumpLeg: string | null } {
  const { jumpLeg, jumpLegs } = challenge;
  const jumpHosts = jumpLegs === undefined ? 0 : jumpLegs - 1;
  const targetId = isSshExecutionTargetId(challenge.host) ? challenge.host : null;
  const presented = targetId ? null : parseKnownHostName(challenge.host);
  const base: SshTargetDescriptor = target ??
    describeSshTarget(targetId) ?? {
      displayName: null,
      alias: null,
      user: null,
      host: presented?.host ?? "this server",
      port: presented?.port ?? null,
      jumps: [],
      jumpCount: 0,
    };
  const withRoute = { ...base, jumpCount: Math.max(base.jumpCount, jumpHosts) };
  if (!presented) return { target: withRoute, jumpLeg: null };
  if (jumpLeg !== undefined && jumpLeg < jumpHosts + 1)
    return {
      target: withRoute,
      jumpLeg: formatSshJumpLeg(
        jumpLeg,
        jumpHosts,
        formatSshDestination({ ...presented, user: null }),
      ),
    };
  return { target: { ...withRoute, host: presented.host, port: presented.port }, jumpLeg: null };
}
