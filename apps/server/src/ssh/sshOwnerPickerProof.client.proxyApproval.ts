/**
 * U27 step 4 / U32 proxy command approvals on the owner session (owner-wide, Request 200–203).
 * Each method accepts only its own reply kind.
 *
 * @module sshOwnerPickerProof.client.proxyApproval
 */
import type { PickerProofOperation } from "./sshOwnerPickerProof.codec.ts";
import type { Outcome } from "./sshOwnerPickerProof.codec.outcome.ts";
import type {
  ProxyApprovalRecord,
  ProxyCommandApproval,
} from "./sshOwnerPickerProof.codec.proxyApproval.ts";
import { invalid } from "./sshOwnerPickerProof.codec.wire.ts";

export interface PickerProofProxyApprovalClient {
  /** What the alias's config needs approved (or `clear`, or the refused directive). */
  inspect(alias: string): Promise<ProxyCommandApproval>;
  /** Approves the exact command the challenge was issued for; answers the next item. */
  approve(challenge: Uint8Array): Promise<ProxyCommandApproval>;
  revoke(alias: string): Promise<ReadonlyArray<ProxyApprovalRecord>>;
  list(): Promise<ReadonlyArray<ProxyApprovalRecord>>;
}

export function makePickerProofProxyApprovalClient(
  execute: (operation: PickerProofOperation) => Promise<Outcome>,
): PickerProofProxyApprovalClient {
  const approval = async (operation: PickerProofOperation) => {
    const outcome = await execute(operation);
    return outcome.kind === "proxyCommandApproval" ? outcome.value : invalid();
  };
  const records = async (operation: PickerProofOperation) => {
    const outcome = await execute(operation);
    return outcome.kind === "proxyApprovals" ? outcome.value : invalid();
  };
  return {
    inspect: (alias) => approval({ kind: "inspectProxyCommand", targetId: alias }),
    approve: (challenge) =>
      approval({ kind: "approveProxyCommand", challenge: Uint8Array.from(challenge) }),
    revoke: (alias) => records({ kind: "revokeProxyCommand", targetId: alias }),
    list: () => records({ kind: "listProxyApprovals" }),
  };
}
