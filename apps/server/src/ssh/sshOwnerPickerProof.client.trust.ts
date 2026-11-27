import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";
import type { PickerProofTrust, TrustOperation } from "./sshOwnerPickerProof.codec.trust.ts";

/**
 * Trust inspection and approval for one owner or bound target. U27: `jumpLeg`
 * (1-based, the destination last) asks for one route leg on inspection and
 * must match the leg a challenge was issued for on approval.
 */
export const makePickerProofTrustMethods = (
  trust: (operation: TrustOperation) => Promise<PickerProofTrust>,
) => ({
  inspectTrust: (jumpLeg?: number) =>
    trust({ kind: "inspectTrust", ...(jumpLeg === undefined ? {} : { jumpLeg }) }),
  async approveTrust(challenge: Uint8Array, jumpLeg?: number) {
    if (!challenge.length || challenge.length > 1_024)
      throw new PickerProofOwnerError("invalidOperands");
    return trust({
      kind: "approveTrust",
      challenge: Uint8Array.from(challenge),
      ...(jumpLeg === undefined ? {} : { jumpLeg }),
    });
  },
});
