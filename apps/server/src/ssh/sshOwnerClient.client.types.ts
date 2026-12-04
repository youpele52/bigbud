import type { CodexSshOwner } from "../codex/codexAppServerManager.process.remote.owner.ts";
import type { OpencodeV2ServiceBinding } from "./sshOwnerRemotePath.ts";
import type { PiRpcOwner } from "../provider/Layers/Pi/RpcProcess.owner.ts";
import type { RemoteAgentProxyLease } from "../remote-agent/remoteAgentConnection.owner.ts";
import type { ClientRelaySshOwner } from "../remote-backend/clientRelay.ssh.owner.ts";
import type { SshOwnerClientAttachment } from "./sshOwnerClient.attachment.ts";
import type { SshOwnerClientAgentProxyInput } from "./sshOwnerClient.client.agentProxy.ts";
import type { SshOwnerClientAgentActionInput } from "./sshOwnerClient.client.agentAction.ts";
import type { AgentActionResult } from "./sshOwnerClient.codec.agentAction.ts";
import type { SshOwnerClientAliasConfig } from "./sshOwnerClient.client.alias.ts";
import type { ScopedSshOwnerStartupOptions } from "./sshOwnerClient.client.scopedStartup.ts";
import type { makeSshOwnerGitAdvertisement } from "./sshOwnerClient.client.scopedDuplex.ts";
import type {
  SshOwnerClientOwner,
  SshOwnerClientSessionOptions,
} from "./sshOwnerClient.client.session.types.ts";
import type { SshOwnerClientAgentFixture } from "./sshOwnerClient.codec.agentProxy.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { SshOwnerClientProviderFixture } from "./sshOwnerClient.codec.provider.ts";
import type { ClientRelayDeployment } from "../remote-backend/clientRelay.ssh.owner.ts";

export interface SshOwnerClientOwnerOptions
  extends SshOwnerClientSessionOptions, ScopedSshOwnerStartupOptions {
  readonly binary: string;
  readonly lockFile: string;
  readonly sshBinary: string;
  readonly keyscanBinary: string;
  /**
   * Fixture target facts. A production owner starts without a target, so these
   * are absent there and every target comes from a request descriptor.
   */
  readonly host?: string;
  readonly port?: number;
  readonly user?: string;
  readonly identityFile?: string;
  readonly knownHostsFile?: string;
  readonly aliasConfig?: SshOwnerClientAliasConfig;
  readonly attachment?: SshOwnerClientAttachment;
  readonly workspaceRoot?: string;
  readonly devInteractiveTerminal?: boolean;
  readonly agentProxyFixture?: SshOwnerClientAgentFixture;
  readonly clientRelayFixture?: ClientRelayDeployment;
  readonly codexFixture?: SshOwnerClientProviderFixture;
  /** Product provider service: owner-selected executable and fixed recipe. */
  readonly providerService?: {
    readonly kind: "pi" | "codex";
    readonly binaryPath: string;
  };
  /**
   * Product OpenCode v2 service: the owner selects the executable, `serve` argv,
   * remote port, listener, forward and per-lease credential. The configured
   * path is a trusted profile setting, never a request operand.
   */
  readonly opencodeV2Service?: OpencodeV2ServiceBinding;
  /**
   * Composition-only fact from the profile settings: a configured-but-unusable
   * v2 binding. It never reaches argv; it lets the provider report the exact
   * typed refusal instead of a generic "owner unavailable".
   */
  readonly opencodeV2Refusal?: import("./sshOwnerProviderServices.ts").SshOwnerOpencodeV2ServiceRefusal;
  /**
   * Production only: owner-selected installed agent used by per-target proxy
   * leases. The owner validates the digest and state directory itself.
   */
  readonly agentService?: {
    readonly binaryPath: string;
    readonly sha256: string;
    readonly stateDir: string;
  };
  readonly piFixture?: SshOwnerClientProviderFixture;
  readonly identityAgentPath?: string;
  /** Startup-bound Linux proof, never derived from an operation or renderer input. */
  readonly installedAgentStateDir?: string;
  /**
   * Production launch only: use the cleared environment allowlist and bound the
   * handshake. Callers never supply the executable, argv or environment.
   */
  readonly productionLaunch?: {
    readonly startupDeadlineMs: number;
    /** `bbso1:<kind>:<hex>`; the owner validates it against `stateDirectory`. */
    readonly profileBindingText: string;
    readonly stateDirectory: string;
    /**
     * The user's SSH config files. The owner re-reads an alias target's policy
     * from them on every resolution; only paths cross, never config text.
     */
    readonly aliasConfig?: string;
    readonly systemConfig?: string;
    /**
     * U28: the launcher's agent socket (`SSH_AUTH_SOCK`). The owner forwards it
     * only for a host whose config says `ForwardAgent yes` without `IdentityAgent`.
     */
    readonly forwardAgentSocket?: string;
  };
}

export type SshOwnerClientAttachOptions = SshOwnerClientSessionOptions &
  SshOwnerClientAttachment & {
    /** The 32-byte artifact identity this backend would launch; production always sends it. */
    readonly expectedArtifactIdentity?: Uint8Array;
    /**
     * Probe only: refuse (`profileMismatch`) an owner whose identity equals the expected
     * one before any hello, so it never rebinds or reconciles for a session we will not
     * keep. An owner from another build still gets the hello and retires itself.
     */
    readonly refuseMatchingArtifact?: boolean;
  };

export interface LaunchedSshOwnerClientOwner
  extends SshOwnerClientOwner, ClientRelaySshOwner, CodexSshOwner {
  readonly piRpcOwner: PiRpcOwner;
  /** Owner-selected OpenCode v2 lane for a pinned, single-target owner. */
  readonly opencodeV2Lane?: import("./sshOwnerClient.client.providerPorts.ts").SshOwnerClientOpencodeV2Lane;
  /** The trusted v2 binding this owner was launched with, if any. */
  readonly opencodeV2Service?: OpencodeV2ServiceBinding;
  /** A configured-but-unusable v2 binding from the profile settings. */
  readonly opencodeV2Refusal?: import("./sshOwnerProviderServices.ts").SshOwnerOpencodeV2ServiceRefusal;
  readonly openGitAdvertisement: ReturnType<typeof makeSshOwnerGitAdvertisement>;
  openSshOwnerAgentProxy(
    input: SshOwnerClientAgentProxyInput,
    signal?: AbortSignal,
  ): Promise<RemoteAgentProxyLease>;
  /** Enum-verb owner recipes; no caller command, arguments, cwd or environment. */
  runAgentAction(input: SshOwnerClientAgentActionInput): Promise<AgentActionResult>;
  detach(): Promise<void>;
  retireSupervised(): Promise<void>;
  /** Kills the exact spawned child; production maps this to `reap`. */
  retireSpawned(): Promise<void>;
  killForTest(): Promise<void>;
  /** Proof-only: issue a grant without executing; returns the typed error number. */
  issueSshOwnerGrantForTest(operation: SshOwnerClientOperation): Promise<number | undefined>;
}
