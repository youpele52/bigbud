import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { GitReceiveApproval, GitReceiveState } from "./sshOwnerClient.codec.gitReceive.ts";
import {
  invalid,
  SshOwnerClientOwnerError,
  PROOF_TOKEN_BYTES,
} from "./sshOwnerClient.codec.wire.ts";

/**
 * U15 production Git receive (push) lease on one bound target. The approval fixes the one
 * update the owner may forward; the owner selects the command and creates the socket.
 *
 * @module sshOwnerClient.client.productionGitReceive
 */
export interface SshOwnerClientProductionGitReceiveClient {
  openGitReceive(lease: Uint8Array, approval: GitReceiveApproval): Promise<GitReceiveState>;
  gitReceiveStatus(lease: Uint8Array): Promise<GitReceiveState>;
  closeGitReceive(lease: Uint8Array): Promise<GitReceiveState>;
}

type Execute = (operation: SshOwnerClientOperation) => Promise<Outcome>;

function copyLease(lease: Uint8Array): Uint8Array {
  if (lease.length !== PROOF_TOKEN_BYTES) throw new SshOwnerClientOwnerError("invalidOperands");
  return Uint8Array.from(lease);
}

/** Receive leases poll their status while other targets use the owner, so they queue. */
export function makeSshOwnerClientProductionGitReceiveClient(
  queued: Execute,
): SshOwnerClientProductionGitReceiveClient {
  const receive = async (operation: SshOwnerClientOperation) => {
    const outcome = await queued(operation);
    return outcome.kind === "gitReceive" ? outcome.value : invalid();
  };
  return {
    openGitReceive: (lease, approval) =>
      receive({
        kind: "gitReceiveOpen",
        lease: copyLease(lease),
        workspaceRoot: approval.workspaceRoot,
        repositoryPath: approval.repositoryPath,
        destinationRef: approval.destinationRef,
        expectedOldOid: approval.expectedOldOid,
        sourceOid: approval.sourceOid,
      }),
    gitReceiveStatus: (lease) => receive({ kind: "gitReceiveStatus", lease: copyLease(lease) }),
    closeGitReceive: (lease) => receive({ kind: "gitReceiveClose", lease: copyLease(lease) }),
  };
}
