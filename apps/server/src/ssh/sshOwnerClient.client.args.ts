import { opencodeV2BindingArgs } from "./sshOwnerRemotePath.ts";
import { sshOwnerBindingTiedToLauncher } from "./sshOwnerProfileLifetime.ts";
import type { SshOwnerClientOwnerOptions } from "./sshOwnerClient.client.types.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

/**
 * Builds the only argv a picker/production owner may receive. Fixture modes keep
 * their current order; production mode accepts only profile, state directory
 * and fixed facts.
 *
 * @module sshOwnerClient.client.args
 */

export interface SshOwnerClientProviderFixtureFacts {
  readonly binaryPath: string;
  readonly sha256: string;
  readonly cwd: string;
  readonly threadId: string;
  readonly sessionEpoch: number;
}

export interface SshOwnerClientRelayFixtureFacts {
  readonly nodeBinary: string;
  readonly nodeSha256: string;
  readonly helperEntry: string;
  readonly helperSha256: string;
  readonly authorityId: string;
}

export interface SshOwnerClientTargetFacts {
  readonly targetId: string;
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly identityFile: string;
  readonly knownHostsFile: string;
}

export interface SshOwnerClientArgFacts {
  readonly profileBindingHex: string;
  /** Pinned fixture target facts; absent in production mode. */
  readonly target?: SshOwnerClientTargetFacts;
  readonly attachmentSocket?: string;
  readonly aliasArgs: ReadonlyArray<string>;
  readonly agentFixture?: { readonly binaryPath: string; readonly sha256: string };
  readonly installedAgentState?: string;
  readonly identityAgentPath?: string;
  readonly provider?: SshOwnerClientProviderFixtureFacts & { readonly codex: boolean };
  readonly relay?: SshOwnerClientRelayFixtureFacts;
  readonly scopedArgs: ReadonlyArray<string>;
}

export function sshOwnerClientLaunchArgs(
  options: SshOwnerClientOwnerOptions,
  facts: SshOwnerClientArgFacts,
): ReadonlyArray<string> {
  const production = options.productionLaunch;
  const attach = facts.attachmentSocket ? ["--attach-socket", facts.attachmentSocket] : [];
  const workspace =
    options.workspaceRoot === undefined ? [] : ["--workspace-root", options.workspaceRoot];
  if (production) {
    // No target, host, port, user, identity or known-hosts argument: one owner
    // serves every target from its request descriptors.
    return [
      "--production",
      "--profile",
      production.profileBindingText,
      "--state-dir",
      production.stateDirectory,
      "--ssh",
      options.sshBinary,
      "--keyscan",
      options.keyscanBinary,
      ...(production.aliasConfig === undefined
        ? []
        : [
            ...(production.systemConfig === undefined
              ? []
              : ["--system-config", production.systemConfig]),
            "--alias-config",
            production.aliasConfig,
          ]),
      ...attach,
      ...workspace,
      ...(production.forwardAgentSocket === undefined
        ? []
        : ["--forward-agent-socket", production.forwardAgentSocket]),
      // A non-surviving owner retires with its launcher (FD 3 is the lifetime socket).
      ...(sshOwnerBindingTiedToLauncher(production.profileBindingText)
        ? ["--launcher-lifetime"]
        : []),
      // Owner-selected provider bindings. A request never supplies these.
      ...(options.agentService
        ? [
            "--agent-binary",
            options.agentService.binaryPath,
            "--agent-sha256",
            options.agentService.sha256,
            "--agent-state",
            options.agentService.stateDir,
          ]
        : []),
      ...(options.opencodeV2Service ? opencodeV2BindingArgs(options.opencodeV2Service) : []),
    ];
  }
  const target = facts.target;
  if (!target) throw new SshOwnerClientOwnerError("invalidOperands");
  const provider = facts.provider;
  const relay = facts.relay;
  return [
    facts.profileBindingHex,
    target.targetId,
    options.lockFile,
    options.sshBinary,
    options.keyscanBinary,
    target.host,
    String(target.port),
    target.user,
    target.identityFile,
    target.knownHostsFile,
    ...facts.aliasArgs,
    ...attach,
    ...workspace,
    ...(options.devInteractiveTerminal ? ["--dev-interactive-terminal"] : []),
    ...(facts.agentFixture
      ? [
          "--agent-fixture",
          facts.agentFixture.binaryPath,
          "--agent-sha256",
          facts.agentFixture.sha256,
        ]
      : []),
    ...(facts.installedAgentState === undefined
      ? []
      : ["--installed-agent-state", facts.installedAgentState]),
    ...(options.providerService
      ? ["--provider-service", options.providerService.kind, options.providerService.binaryPath]
      : []),
    ...(options.opencodeV2Service ? opencodeV2BindingArgs(options.opencodeV2Service) : []),
    ...(provider
      ? [
          provider.codex ? "--codex-fixture" : "--pi-fixture",
          provider.binaryPath,
          provider.sha256,
          provider.cwd,
          provider.threadId,
          String(provider.sessionEpoch),
        ]
      : []),
    ...(facts.identityAgentPath ? ["--identity-agent-path", facts.identityAgentPath] : []),
    ...facts.scopedArgs,
    ...(relay
      ? [
          "--client-relay-fixture",
          relay.nodeBinary,
          relay.nodeSha256,
          relay.helperEntry,
          relay.helperSha256,
          relay.authorityId,
        ]
      : []),
  ];
}
