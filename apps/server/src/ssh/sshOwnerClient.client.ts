import { scopedSshOwnerStartup } from "./sshOwnerClient.client.scopedStartup.ts";
import { makeSshOwnerGitAdvertisement } from "./sshOwnerClient.client.scopedDuplex.ts";
import { makeSshOwnerPiClient } from "./sshOwnerClient.client.pi.ts";
import { makeSshOwnerCodexClient } from "./sshOwnerClient.client.codex.ts";
import { validateProofProviderFixture } from "./sshOwnerClient.codec.provider.ts";

import { makeSshOwnerClientRelay } from "./sshOwnerClient.client.relay.ts";
import { reportSshOwnerDiagnostic } from "./sshOwnerDiagnostics.ts";
import { isIPv4 } from "node:net";
import { dirname, isAbsolute } from "node:path";
import { randomBytes } from "node:crypto";

import {
  assertPrivateSshOwnerClientSocketDirectory,
  connectSshOwnerClientAttachment,
  copySshOwnerClientAttachment,
  exchangeSshOwnerClientAttachmentHello,
} from "./sshOwnerClient.attachment.ts";
import { makeSshOwnerAgentProxyClient } from "./sshOwnerClient.client.agentProxy.ts";
import { makeProviderServicePorts } from "./sshOwnerClient.client.providerPorts.ts";
import { sshOwnerAliasStartupArgs } from "./sshOwnerClient.client.alias.ts";
import { sshOwnerClientLaunchArgs } from "./sshOwnerClient.client.args.ts";
import { copySshOwnerClientSessionOptions } from "./sshOwnerClient.client.options.ts";
import {
  openSshOwnerClientSession,
  type SshOwnerClientOwner,
} from "./sshOwnerClient.client.session.ts";
import {
  validateProofAgentFixture,
  validateProofRelayFixture,
} from "./sshOwnerClient.codec.agentProxy.ts";
import {
  encodeHello,
  encodeRequest,
  SshOwnerClientOwnerError,
  type SshOwnerClientOperation,
} from "./sshOwnerClient.codec.ts";
import { makeSshOwnerClientOwnerLifecycle } from "./sshOwnerClient.client.lifecycle.ts";
import { throwSshOwnerClientStartupError } from "./sshOwnerClient.client.startupError.ts";
import { spawnSshOwnerClientPipe } from "./sshOwnerClient.pipe.ts";
import { sshOwnerBindingTiedToLauncher } from "./sshOwnerProfileLifetime.ts";
import {
  validateOpencodeV2ServiceStartup,
  validateProviderServiceStartup,
} from "./sshOwnerClient.client.services.ts";

export type { SshOwnerClientOwner } from "./sshOwnerClient.client.session.ts";
export type {
  SshOwnerClientWorkspaceGitAction,
  SshOwnerClientWorkspaceGitInput,
  SshOwnerClientWorkspaceGitResult,
} from "./sshOwnerClient.codec.git.ts";
export type {
  SshOwnerClientWorkspaceContentMatches,
  SshOwnerClientWorkspaceContentSearchInput,
  SshOwnerClientWorkspaceDirectory,
  SshOwnerClientWorkspaceFile,
  SshOwnerClientWorkspaceIndex,
  SshOwnerClientWorkspaceIndexInput,
  SshOwnerClientWorkspaceListInput,
  SshOwnerClientWorkspaceReadInput,
  SshOwnerClientWorkspaceWriteInput,
} from "./sshOwnerClient.codec.workspace.ts";
export type { SshOwnerClientTerminalReservation } from "./sshOwnerClient.client.terminal.ts";
export type {
  SshOwnerClientPrepareTerminalInput,
  SshOwnerClientTerminal,
} from "./sshOwnerClient.codec.terminal.ts";
export { SshOwnerClientOwnerError };
export type { SshOwnerClientOwnerErrorCode } from "./sshOwnerClient.codec.ts";
export type {
  LaunchedSshOwnerClientOwner,
  SshOwnerClientAttachOptions,
  SshOwnerClientOwnerOptions,
} from "./sshOwnerClient.client.types.ts";

/** The pinned fixture target facts; a production owner has none. */
function fixtureTarget(options: SshOwnerClientOwnerOptions) {
  const { targetId, host, port, user, identityFile, knownHostsFile } = options;
  if (
    targetId === undefined ||
    host === undefined ||
    port === undefined ||
    user === undefined ||
    identityFile === undefined ||
    knownHostsFile === undefined ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    user.length === 0
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  return { targetId, host, port, user, identityFile, knownHostsFile };
}
import type {
  LaunchedSshOwnerClientOwner,
  SshOwnerClientAttachOptions,
  SshOwnerClientOwnerOptions,
} from "./sshOwnerClient.client.types.ts";

/** Only for the private S1 proof. No product composition and no legacy SSH fallback. */
export async function startSshOwnerClientOwner(
  options: SshOwnerClientOwnerOptions,
): Promise<LaunchedSshOwnerClientOwner> {
  const session = copySshOwnerClientSessionOptions(options);
  const { profileBinding, targetId, major } = session;
  const { binary, workspaceRoot } = options;
  const production = options.productionLaunch;
  const fixture = production === undefined ? fixtureTarget(options) : undefined;
  if (
    ![
      binary,
      options.lockFile,
      options.sshBinary,
      options.keyscanBinary,
      ...(fixture === undefined ? [] : [fixture.identityFile, fixture.knownHostsFile]),
    ].every(isAbsolute) ||
    (workspaceRoot !== undefined && (!isAbsolute(workspaceRoot) || workspaceRoot.includes("\0"))) ||
    (options.devInteractiveTerminal === true &&
      (process.platform !== "darwin" || workspaceRoot === undefined)) ||
    (fixture !== undefined &&
      fixture.host !== "::1" &&
      !(isIPv4(fixture.host) && fixture.host.startsWith("127."))) ||
    (fixture === undefined &&
      (options.host !== undefined || options.port !== undefined || options.user !== undefined))
  )
    throw new SshOwnerClientOwnerError("invalidOperands");
  const agentFixture =
    options.agentProxyFixture && validateProofAgentFixture(options.agentProxyFixture);
  const relay = options.clientRelayFixture && validateProofRelayFixture(options.clientRelayFixture);
  if (relay && (process.platform !== "linux" || agentFixture || options.attachment)) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  const codex = options.codexFixture && validateProofProviderFixture(options.codexFixture);
  const pi = options.piFixture && validateProofProviderFixture(options.piFixture);
  const provider = codex ?? pi;
  validateProviderServiceStartup([options.providerService], workspaceRoot);
  validateOpencodeV2ServiceStartup(
    options.opencodeV2Service,
    workspaceRoot,
    production !== undefined,
  );
  const productionAgent = options.agentService;
  if (
    productionAgent !== undefined &&
    (production === undefined ||
      process.platform === "win32" ||
      !isAbsolute(productionAgent.binaryPath) ||
      productionAgent.binaryPath.includes("\0") ||
      !/^[a-f0-9]{64}$/.test(productionAgent.sha256) ||
      !isAbsolute(productionAgent.stateDir) ||
      productionAgent.stateDir.includes("\0"))
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  if (
    options.providerService?.kind !== undefined &&
    options.providerService.kind !== "pi" &&
    options.providerService.kind !== "codex"
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  if (options.providerService && provider) throw new SshOwnerClientOwnerError("invalidOperands");
  if (
    (codex && pi) ||
    (provider &&
      (process.platform !== "linux" ||
        provider.cwd !== workspaceRoot ||
        agentFixture ||
        relay ||
        options.attachment))
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  const agentPath = options.identityAgentPath;
  if (
    agentPath !== undefined &&
    (process.platform === "win32" || !isAbsolute(agentPath) || agentPath.includes("\0"))
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  const scoped = scopedSshOwnerStartup(options);
  const aliasArgs = sshOwnerAliasStartupArgs(options.aliasConfig);
  if (
    options.opencodeV2Service !== undefined &&
    production === undefined &&
    targetId === undefined
  ) {
    // A pinned fixture target owns exactly one v2 listener; a multi-target
    // production owner binds its own per-target client from the handle.
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  if (
    scoped.args.length &&
    (provider ||
      relay ||
      agentFixture ||
      (options.attachment && !options.posixPickerMaster) ||
      (options.posixWorkspaceSnapshotCancellation
        ? !workspaceRoot || options.attachment
        : workspaceRoot !== undefined || options.aliasConfig || options.devInteractiveTerminal) ||
      agentPath !== undefined)
  )
    throw new SshOwnerClientOwnerError("invalidOperands");
  const installed = options.installedAgentStateDir;
  if (
    installed !== undefined &&
    (process.platform !== "linux" ||
      !agentFixture ||
      !isAbsolute(installed) ||
      installed.includes("\0"))
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  const attachment = options.attachment && copySshOwnerClientAttachment(options.attachment);
  if (attachment) await assertPrivateSshOwnerClientSocketDirectory(attachment.socketPath);
  const launchArgs = sshOwnerClientLaunchArgs(options, {
    profileBindingHex: profileBinding.toString("hex"),
    ...(fixture === undefined ? {} : { target: fixture }),
    ...(attachment ? { attachmentSocket: attachment.socketPath } : {}),
    aliasArgs,
    ...(agentFixture ? { agentFixture } : {}),
    ...(installed === undefined ? {} : { installedAgentState: installed }),
    ...(agentPath === undefined ? {} : { identityAgentPath: agentPath }),
    ...(provider ? { provider: { ...provider, codex: codex !== undefined } } : {}),
    ...(relay ? { relay } : {}),
    scopedArgs: scoped.args,
  });
  let pipe: ReturnType<typeof spawnSshOwnerClientPipe>;
  try {
    pipe = spawnSshOwnerClientPipe(
      binary,
      launchArgs,
      dirname(options.lockFile),
      !production &&
        (agentFixture !== undefined ||
          relay !== undefined ||
          provider !== undefined ||
          options.providerService !== undefined ||
          scoped.git !== undefined),
      !production && scoped.pickerCancellation,
      // FD 3 lifetime socket: supervised dev terminals, and non-surviving production owners.
      production
        ? sshOwnerBindingTiedToLauncher(production.profileBindingText)
        : Boolean(attachment && options.devInteractiveTerminal),
      production === undefined
        ? {}
        : {
            environment: {},
            clearEnvironment: true,
            startupDeadlineMs: production.startupDeadlineMs,
          },
    );
  } catch {
    throw new SshOwnerClientOwnerError("ownerUnavailable");
  }

  const {
    owner,
    stopAdmission,
    executeSshOwnerAgentProxy,
    probeSshOwnerProvider,
    executeSshOwnerOperation,
    opencodeBinding,
    executeAgentAction,
  } = await openSshOwnerClientSession(
    pipe,
    session,
    () => pipe.exchange(encodeHello(profileBinding, major, attachment?.capability)),
    scoped.pickerCancellation ? pipe.sendPickerCancellation : undefined,
    pipe.onLost,
  )
    .then((session) => {
      pipe.sealStartup();
      return session;
    })
    .catch((error: unknown) => {
      pipe.sealStartup();
      throwSshOwnerClientStartupError(error, pipe, options.productionLaunch?.startupDeadlineMs);
    });
  pipe.sealStartupConfigDiagnostic();
  const providerPorts = makeProviderServicePorts({
    targetId,
    options,
    binding: opencodeBinding,
    executeOperation: executeSshOwnerOperation,
  });
  return Object.assign(
    owner,
    makeSshOwnerCodexClient(
      targetId ?? "",
      codex,
      pipe.takeAgentProxyPipes,
      executeSshOwnerAgentProxy,
      (runtime) => probeSshOwnerProvider("codex", runtime),
    ),
    {
      ...providerPorts,
      openGitAdvertisement: makeSshOwnerGitAdvertisement(
        targetId ?? "",
        scoped.git,
        pipe.takeAgentProxyPipes,
        executeSshOwnerAgentProxy,
      ),
      piRpcOwner: makeSshOwnerPiClient(
        targetId ?? "",
        pi,
        options.providerService?.kind === "pi" ? options.providerService.binaryPath : undefined,
        pipe.takeAgentProxyPipes,
        executeSshOwnerAgentProxy,
        (runtime) => probeSshOwnerProvider("pi", runtime),
      ),
      runAgentAction: executeAgentAction,
      openSshOwnerAgentProxy: makeSshOwnerAgentProxyClient(
        targetId ?? "",
        agentFixture,
        pipe.takeAgentProxyPipes,
        executeSshOwnerAgentProxy,
      ),
      openClientRelay: makeSshOwnerClientRelay(
        targetId ?? "",
        relay,
        pipe.takeAgentProxyPipes,
        executeSshOwnerAgentProxy,
      ),
      async issueSshOwnerGrantForTest(operation: SshOwnerClientOperation) {
        const requestId = randomBytes(16);
        const reply = await pipe.exchange(
          encodeRequest({
            requestId,
            ownerEpoch: owner.ownerEpoch,
            generation: owner.targetGeneration,
            targetId: targetId ?? "",
            operation,
          }),
        );
        if (reply.kind !== "grantReply" || !Buffer.from(reply.requestId).equals(requestId)) {
          throw new SshOwnerClientOwnerError("protocolError");
        }
        return reply.error === 0 ? undefined : reply.error;
      },
      ...makeSshOwnerClientOwnerLifecycle(pipe, stopAdmission),
    },
  );
}

/** Authenticate the surviving S1 proof owner without spawning or falling back. */
export async function attachSshOwnerClientOwner(
  options: SshOwnerClientAttachOptions,
): Promise<SshOwnerClientOwner> {
  const session = copySshOwnerClientSessionOptions(options);
  const { socketPath, capability } = copySshOwnerClientAttachment(options);
  const pipe = await connectSshOwnerClientAttachment(socketPath);
  try {
    const { owner } = await openSshOwnerClientSession(
      pipe,
      session,
      () =>
        exchangeSshOwnerClientAttachmentHello(
          pipe,
          capability,
          session.profileBinding,
          session.major,
          options.expectedArtifactIdentity,
          options.refuseMatchingArtifact,
        ),
      undefined,
      pipe.onLost,
    );
    reportSshOwnerDiagnostic({
      kind: "attachmentState",
      connectionId: pipe.diagnosticId,
      state: "sessionOpened",
    });
    return owner;
  } catch (error) {
    reportSshOwnerDiagnostic({
      kind: "attachmentState",
      connectionId: pipe.diagnosticId,
      state: "sessionFailed",
    });
    throw error;
  }
}
