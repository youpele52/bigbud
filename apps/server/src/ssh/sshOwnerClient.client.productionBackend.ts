import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type {
  ClientRelayLeaseState,
  DeploymentStepOperands,
  DeploymentStepState,
} from "./sshOwnerClient.codec.backend.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import {
  invalid,
  SshOwnerClientOwnerError,
  PROOF_TOKEN_BYTES,
} from "./sshOwnerClient.codec.wire.ts";

/** The persisted profile's pinned relay installation; never a renderer value. */
export interface ClientRelayLeaseBinding {
  readonly nodeBinary: string;
  readonly nodeSha256: string;
  readonly helperEntry: string;
  readonly helperSha256: string;
  readonly authorityId: string;
}

/**
 * W2 T-backend production leases on one bound target. The caller-chosen lease token
 * is the operation identity: opening the same token again, or reading its status,
 * returns the retained outcome and never dispatches the step a second time.
 */
export interface SshOwnerClientProductionBackendClient {
  openDeploymentStep(lease: Uint8Array, step: DeploymentStepOperands): Promise<DeploymentStepState>;
  deploymentStepStatus(lease: Uint8Array): Promise<DeploymentStepState>;
  /** Cancel this step lease only; the owner kills its child and confirms the reap. */
  cancelDeploymentStep(lease: Uint8Array): Promise<DeploymentStepState>;
  openClientRelayLease(
    lease: Uint8Array,
    binding: ClientRelayLeaseBinding,
  ): Promise<ClientRelayLeaseState>;
  clientRelayLeaseStatus(lease: Uint8Array): Promise<ClientRelayLeaseState>;
  closeClientRelayLease(lease: Uint8Array): Promise<ClientRelayLeaseState>;
}

type Execute = (operation: SshOwnerClientOperation) => Promise<Outcome>;

const copyLease = (lease: Uint8Array) => {
  if (lease.length !== PROOF_TOKEN_BYTES) throw new SshOwnerClientOwnerError("invalidOperands");
  return Uint8Array.from(lease);
};

export function makeSshOwnerClientProductionBackendClient(
  execute: Execute,
): SshOwnerClientProductionBackendClient {
  const step = async (operation: SshOwnerClientOperation) => {
    const outcome = await execute(operation);
    return outcome.kind === "deploymentStep" ? outcome.value : invalid();
  };
  const relay = async (operation: SshOwnerClientOperation) => {
    const outcome = await execute(operation);
    return outcome.kind === "clientRelayLease" ? outcome.value : invalid();
  };
  return {
    openDeploymentStep: (lease, operands) =>
      step({ kind: "deploymentStepOpen", lease: copyLease(lease), step: operands }),
    deploymentStepStatus: (lease) =>
      step({ kind: "deploymentStepStatus", lease: copyLease(lease) }),
    cancelDeploymentStep: (lease) =>
      step({ kind: "deploymentStepCancel", lease: copyLease(lease) }),
    openClientRelayLease: (lease, binding) =>
      relay({ kind: "clientRelayLeaseOpen", lease: copyLease(lease), ...binding }),
    clientRelayLeaseStatus: (lease) =>
      relay({ kind: "clientRelayLeaseStatus", lease: copyLease(lease) }),
    closeClientRelayLease: (lease) =>
      relay({ kind: "clientRelayLeaseClose", lease: copyLease(lease) }),
  };
}
