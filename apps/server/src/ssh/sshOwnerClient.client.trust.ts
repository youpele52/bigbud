import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import type { SshOwnerClientTrust, TrustOperation } from "./sshOwnerClient.codec.trust.ts";

/**
 * Trust inspection and approval for one owner or bound target. U27: `jumpLeg`
 * (1-based, the destination last) asks for one route leg on inspection and
 * must match the leg a challenge was issued for on approval.
 */
export const makeSshOwnerClientTrustMethods = (
  trust: (operation: TrustOperation) => Promise<SshOwnerClientTrust>,
) => ({
  inspectTrust: (jumpLeg?: number) =>
    trust({ kind: "inspectTrust", ...(jumpLeg === undefined ? {} : { jumpLeg }) }),
  async approveTrust(challenge: Uint8Array, jumpLeg?: number) {
    if (!challenge.length || challenge.length > 1_024)
      throw new SshOwnerClientOwnerError("invalidOperands");
    return trust({
      kind: "approveTrust",
      challenge: Uint8Array.from(challenge),
      ...(jumpLeg === undefined ? {} : { jumpLeg }),
    });
  },
});
