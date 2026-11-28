import type * as SqlClient from "effect/unstable/sql/SqlClient";

import type { PickerProofHealthClient } from "./sshOwnerPickerProof.client.health.ts";
import type { PickerProofListClient } from "./sshOwnerPickerProof.client.list.ts";
import type { PickerProofTerminalClient } from "./sshOwnerPickerProof.client.terminal.ts";
import type { PickerProofTrackedGitClient } from "./sshOwnerPickerProof.client.trackedPush.ts";
import type { PickerProofWorkspaceClient } from "./sshOwnerPickerProof.client.workspace.ts";
import type { PickerProofConnection, PickerProofTrust } from "./sshOwnerPickerProof.codec.ts";
import type { PickerProofDeploymentClient } from "./sshOwnerPickerProof.deployment.ts";
import type { PickerProofAliasClient } from "./sshOwnerPickerProof.client.aliases.ts";
import type { PickerProofProductionProxyClient } from "./sshOwnerPickerProof.client.productionProxy.ts";
import type { PickerProofPeerProductionClient } from "./sshOwnerPickerProof.client.peerProduction.ts";

export interface PickerProofSessionOptions {
  readonly profileBinding: Uint8Array;
  /**
   * Pinned fixture target, or the production client's primary target. A
   * production owner started without a target has none at spawn.
   */
  readonly targetId?: string;
  readonly sql: SqlClient.SqlClient;
  readonly major?: number;
  /**
   * Durable profile scope for the production restart reconciliation. The fixture
   * handshake never reads it; a production owner that asks without it is refused.
   */
  readonly profileScope?: string;
}

/** The owner's acknowledgement of one exact restart reconciliation round. */
export interface PickerProofReconciliation {
  readonly acknowledged: boolean;
  readonly retirements: number;
  readonly panes: number;
}

export interface PickerProofHydratedStorage {
  readonly writerEpoch: string;
  readonly seq: number;
  readonly disconnected: boolean;
}

/**
 * One resolved target on a shared owner (W3.7). Every request carries the
 * descriptor; grants are bound to this exact target and generation. Terminal
 * leases are target-scoped: a lease opened through one target never answers a
 * request for another.
 */
export interface PickerProofBoundTarget
  extends
    PickerProofListClient,
    PickerProofHealthClient,
    PickerProofTerminalClient,
    PickerProofProductionProxyClient,
    PickerProofWorkspaceClient {
  readonly targetId: string;
  /** Current generation; rotates on Connect/Disconnect. */
  readonly generation: Uint8Array;
  readonly hydratedStorage?: PickerProofHydratedStorage | undefined;
  /** Manual Reconnect: the target's gate publishes `connecting` and runs its handshake. */
  resetConnection?(): Promise<void>;
  inspectTrust(jumpLeg?: number): Promise<PickerProofTrust>;
  approveTrust(challenge: Uint8Array, jumpLeg?: number): Promise<PickerProofTrust>;
  connect(): Promise<PickerProofConnection>;
  disconnect(): Promise<PickerProofConnection>;
}

export interface PickerProofOwner
  extends
    PickerProofListClient,
    PickerProofHealthClient,
    PickerProofWorkspaceClient,
    PickerProofTerminalClient,
    PickerProofDeploymentClient,
    PickerProofTrackedGitClient,
    PickerProofAliasClient {
  readonly ownerEpoch: Uint8Array;
  /** The owner started without a pinned target (W3.7). */
  readonly multiTarget: boolean;
  /** Current owner target generation; rotates on Connect/Disconnect. */
  readonly targetGeneration: Uint8Array;
  /** Owner-resolved alias route/trust digest; undefined without an alias policy. */
  readonly aliasDescriptor?: Uint8Array | undefined;
  /** Optional verbs the owner announced (HelloAccepted 14), such as `workspace.patch`. */
  readonly capabilities?: ReadonlySet<string>;
  /** The exact storage snapshot this session acknowledged during its handshake. */
  readonly hydratedStorage?: PickerProofHydratedStorage | undefined;
  /** The owner acknowledged the restart reconciliation this session answered. */
  readonly reconciliation?: PickerProofReconciliation | undefined;
  /** The exact reconciliation snapshot this session sent (production only). */
  readonly acknowledgedSnapshot?: import("./sshOwnerProductionHydration.ts").SshOwnerHydrationSnapshot;
  /** U24 owner-wide peer enrollment and relay (production owner only). */
  readonly peerProduction: PickerProofPeerProductionClient;
  /** Drain-time owner shutdown: every master and lease closed, then the owner exits. */
  readonly shutdownOwner?: () => Promise<
    import("./sshOwnerPickerProof.codec.ownerShutdown.ts").OwnerShutdownReport
  >;
  /** Owner-private verified-target record (owner-wide, read-only). */
  readonly listTrustedTargets?: () => Promise<ReadonlyArray<string>>;
  /** U27 step 4 / U32 proxy command approvals (owner-wide, production owner only). */
  readonly proxyApprovals?: import("./sshOwnerPickerProof.client.proxyApproval.ts").PickerProofProxyApprovalClient;
  /** Fires when the inherited channel is lost unexpectedly or the session fail-closes (not on detach). */
  onLost(listener: () => void): () => void;
  /** Binds one target for per-target requests (W3.7). */
  /** `binding` is required: every caller passes its cancellation (or `{ signal: undefined }`). */
  bindTarget(
    input: import("./sshOwnerPickerProof.codec.target.ts").ProofTargetDescriptorInput,
    binding: import("./sshOwnerPickerProof.client.session.bind.ts").TargetBinding,
  ): PickerProofBoundTarget;
  inspectTrust(jumpLeg?: number): Promise<PickerProofTrust>;
  approveTrust(challenge: Uint8Array, jumpLeg?: number): Promise<PickerProofTrust>;
  connect(): Promise<PickerProofConnection>;
  disconnect(): Promise<PickerProofConnection>;
  unlockSyntheticPosixPassword(): Promise<void>;
  close(): Promise<void>;
}
