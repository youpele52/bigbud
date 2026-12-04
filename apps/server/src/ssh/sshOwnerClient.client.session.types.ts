import type * as SqlClient from "effect/unstable/sql/SqlClient";

import type { SshOwnerClientHealthClient } from "./sshOwnerClient.client.health.ts";
import type { SshOwnerClientListClient } from "./sshOwnerClient.client.list.ts";
import type { SshOwnerClientTerminalClient } from "./sshOwnerClient.client.terminal.ts";
import type { SshOwnerClientTrackedGitClient } from "./sshOwnerClient.client.trackedPush.ts";
import type { SshOwnerClientWorkspaceClient } from "./sshOwnerClient.client.workspace.ts";
import type { SshOwnerClientConnection, SshOwnerClientTrust } from "./sshOwnerClient.codec.ts";
import type { SshOwnerClientDeploymentClient } from "./sshOwnerClient.deployment.ts";
import type { SshOwnerClientAliasClient } from "./sshOwnerClient.client.aliases.ts";
import type { SshOwnerClientProductionProxyClient } from "./sshOwnerClient.client.productionProxy.ts";
import type { SshOwnerClientPeerProductionClient } from "./sshOwnerClient.client.peerProduction.ts";

export interface SshOwnerClientSessionOptions {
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
  /** Restricted reconciliation omits all legacy pane and retirement rows. */
  readonly freshLoginOnly?: boolean;
}

/** The owner's acknowledgement of one exact restart reconciliation round. */
export interface SshOwnerClientReconciliation {
  readonly acknowledged: boolean;
  readonly retirements: number;
  readonly panes: number;
}

export interface SshOwnerClientHydratedStorage {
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
export interface SshOwnerClientBoundTarget
  extends
    SshOwnerClientListClient,
    SshOwnerClientHealthClient,
    SshOwnerClientTerminalClient,
    SshOwnerClientProductionProxyClient,
    SshOwnerClientWorkspaceClient {
  readonly targetId: string;
  /** Current generation; rotates on Connect/Disconnect. */
  readonly generation: Uint8Array;
  readonly hydratedStorage?: SshOwnerClientHydratedStorage | undefined;
  /** Manual Reconnect: the target's gate publishes `connecting` and runs its handshake. */
  resetConnection?(): Promise<void>;
  inspectTrust(jumpLeg?: number): Promise<SshOwnerClientTrust>;
  approveTrust(challenge: Uint8Array, jumpLeg?: number): Promise<SshOwnerClientTrust>;
  connect(): Promise<SshOwnerClientConnection>;
  disconnect(): Promise<SshOwnerClientConnection>;
}

export interface SshOwnerClientOwner
  extends
    SshOwnerClientListClient,
    SshOwnerClientHealthClient,
    SshOwnerClientWorkspaceClient,
    SshOwnerClientTerminalClient,
    SshOwnerClientDeploymentClient,
    SshOwnerClientTrackedGitClient,
    SshOwnerClientAliasClient {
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
  readonly hydratedStorage?: SshOwnerClientHydratedStorage | undefined;
  /** The owner acknowledged the restart reconciliation this session answered. */
  readonly reconciliation?: SshOwnerClientReconciliation | undefined;
  /** The exact reconciliation snapshot this session sent (production only). */
  readonly acknowledgedSnapshot?: import("./sshOwnerProductionHydration.ts").SshOwnerHydrationSnapshot;
  /** U24 owner-wide peer enrollment and relay (production owner only). */
  readonly peerProduction: SshOwnerClientPeerProductionClient;
  /** Drain-time owner shutdown: every master and lease closed, then the owner exits. */
  readonly shutdownOwner?: () => Promise<
    import("./sshOwnerClient.codec.ownerShutdown.ts").OwnerShutdownReport
  >;
  /** Owner-private verified-target record (owner-wide, read-only). */
  readonly listTrustedTargets?: () => Promise<ReadonlyArray<string>>;
  /** U27 step 4 / U32 proxy command approvals (owner-wide, production owner only). */
  readonly proxyApprovals?: import("./sshOwnerClient.client.proxyApproval.ts").SshOwnerClientProxyApprovalClient;
  /** Fires when the inherited channel is lost unexpectedly or the session fail-closes (not on detach). */
  onLost(listener: () => void): () => void;
  /** Binds one target for per-target requests (W3.7). */
  /** `binding` is required: every caller passes its cancellation (or `{ signal: undefined }`). */
  bindTarget(
    input: import("./sshOwnerClient.codec.target.ts").SshOwnerTargetDescriptorInput,
    binding: import("./sshOwnerClient.client.session.bind.ts").TargetBinding,
  ): SshOwnerClientBoundTarget;
  inspectTrust(jumpLeg?: number): Promise<SshOwnerClientTrust>;
  approveTrust(challenge: Uint8Array, jumpLeg?: number): Promise<SshOwnerClientTrust>;
  connect(): Promise<SshOwnerClientConnection>;
  disconnect(): Promise<SshOwnerClientConnection>;
  unlockSyntheticPosixPassword(): Promise<void>;
  close(): Promise<void>;
}
