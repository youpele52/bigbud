import { randomBytes } from "node:crypto";

import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { SshOwnerAgentProxyStatus } from "./sshOwnerClient.codec.agentProxy.ts";
import type {
  SshOwnerOpencodeServiceScope,
  SshOwnerOpencodeState,
} from "./sshOwnerClient.codec.opencode.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import type { GitUploadState } from "./sshOwnerClient.codec.gitUpload.ts";
import type { TerminalHookRelayState } from "./sshOwnerClient.codec.terminalHookRelay.ts";
import {
  makeSshOwnerClientProductionBackendClient,
  type SshOwnerClientProductionBackendClient,
} from "./sshOwnerClient.client.productionBackend.ts";
import {
  makeSshOwnerClientProductionAgentControlClient,
  type SshOwnerClientProductionAgentControlClient,
} from "./sshOwnerClient.client.productionAgentControl.ts";
import {
  makeSshOwnerClientProductionShellClient,
  type SshOwnerClientProductionShellClient,
} from "./sshOwnerClient.client.productionShell.ts";
import {
  makeSshOwnerClientProductionProviderClient,
  type SshOwnerClientProductionProviderClient,
} from "./sshOwnerClient.client.productionProvider.ts";
import {
  makeSshOwnerClientProductionCredentialClient,
  type SshOwnerClientProductionCredentialClient,
} from "./sshOwnerClient.client.productionCredential.ts";
import {
  makeSshOwnerClientProductionGitReceiveClient,
  type SshOwnerClientProductionGitReceiveClient,
} from "./sshOwnerClient.client.productionGitReceive.ts";
import {
  invalid,
  SshOwnerClientOwnerError,
  PROOF_TOKEN_BYTES,
} from "./sshOwnerClient.codec.wire.ts";

/**
 * Production per-target proxy leases. Both the agent proxy and OpenCode are
 * opened with owner-selected bindings: the caller never names an executable,
 * argument or listener, and each lease stays with the target that opened it.
 */
export interface SshOwnerClientProductionProxyClient
  extends
    SshOwnerClientProductionBackendClient,
    SshOwnerClientProductionShellClient,
    SshOwnerClientProductionProviderClient,
    SshOwnerClientProductionGitReceiveClient,
    SshOwnerClientProductionCredentialClient,
    SshOwnerClientProductionAgentControlClient {
  /** Open the target's owner-selected agent proxy over its verified master. */
  openAgentProxy(): Promise<SshOwnerAgentProxyStatus>;
  agentProxyStatus(lease: Uint8Array, pid: number): Promise<SshOwnerAgentProxyStatus>;
  closeAgentProxy(
    lease: Uint8Array,
    pid: number,
    request: { readonly terminate: boolean; readonly timeoutMs: number },
  ): Promise<SshOwnerAgentProxyStatus>;
  /** Bind the target's owner-selected OpenCode v1 listener for one session. */
  openOpencode(scope: SshOwnerOpencodeServiceScope): Promise<SshOwnerOpencodeState>;
  opencodeStatus(lease: Uint8Array): Promise<SshOwnerOpencodeState>;
  closeOpencode(lease: Uint8Array): Promise<SshOwnerOpencodeState>;
  /**
   * Bind the target's owner-selected OpenCode v2 listener for one session. The
   * owner selects the executable, argv, remote port, profile and credential;
   * the ready state carries only the local listener and that credential.
   */
  openOpencodeV2(
    lease: Uint8Array,
    scope: SshOwnerOpencodeServiceScope,
  ): Promise<SshOwnerOpencodeState>;
  opencodeV2Status(lease: Uint8Array): Promise<SshOwnerOpencodeState>;
  closeOpencodeV2(lease: Uint8Array): Promise<SshOwnerOpencodeState>;
  /**
   * U15: open the target's read-only Git upload lease for one repository inside one
   * workspace root. The owner selects the command and creates the socket.
   */
  openGitUpload(
    lease: Uint8Array,
    workspaceRoot: string,
    repositoryPath: string,
  ): Promise<GitUploadState>;
  gitUploadStatus(lease: Uint8Array): Promise<GitUploadState>;
  closeGitUpload(lease: Uint8Array): Promise<GitUploadState>;
  /** Direct SSH terminal hook relay: the managed agent's fixed relay, one per target. */
  openTerminalHookRelay(lease: Uint8Array): Promise<TerminalHookRelayState>;
  terminalHookRelayStatus(lease: Uint8Array): Promise<TerminalHookRelayState>;
  closeTerminalHookRelay(lease: Uint8Array): Promise<TerminalHookRelayState>;
}

type Execute = (operation: SshOwnerClientOperation) => Promise<Outcome>;

const copyLease = (lease: Uint8Array) => {
  if (lease.length !== PROOF_TOKEN_BYTES) throw new SshOwnerClientOwnerError("invalidOperands");
  return Uint8Array.from(lease);
};

/**
 * `bound` and `queued` dispatch through the owner session. A production session queues
 * every request FIFO (`client.session.queue`) and passes the same dispatch for both; a
 * caller may still pass a separate `queued` dispatch for the polling lease verbs
 * (OpenCode, Git upload, T-backend deployment and relay).
 */
export function makeSshOwnerClientProductionProxyClient(
  bound: Execute,
  queued: Execute = bound,
): SshOwnerClientProductionProxyClient {
  const execute: Execute = (operation) =>
    operation.kind.startsWith("proofOpencode") ||
    operation.kind.startsWith("gitUpload") ||
    operation.kind.startsWith("terminalHookRelay")
      ? queued(operation)
      : bound(operation);
  const agent = async (operation: SshOwnerClientOperation) => {
    const outcome = await execute(operation);
    return outcome.kind === "proofAgentProxy" ? outcome.value : invalid();
  };
  const opencode = async (operation: SshOwnerClientOperation) => {
    const outcome = await execute(operation);
    return outcome.kind === "proofOpencode" ? outcome.value : invalid();
  };
  const gitUpload = async (operation: SshOwnerClientOperation) => {
    const outcome = await execute(operation);
    return outcome.kind === "gitUpload" ? outcome.value : invalid();
  };
  const relay = async (operation: SshOwnerClientOperation) => {
    const outcome = await execute(operation);
    return outcome.kind === "terminalHookRelay" ? outcome.value : invalid();
  };
  return {
    ...makeSshOwnerClientProductionBackendClient(queued),
    // W2 T-shell exec leases poll their status, so they queue like the other leases.
    ...makeSshOwnerClientProductionShellClient(queued),
    ...makeSshOwnerClientProductionProviderClient(queued),
    ...makeSshOwnerClientProductionGitReceiveClient(queued),
    // In-app password and key passphrase (v1.credential.proto).
    ...makeSshOwnerClientProductionCredentialClient(queued),
    // U25 remote-agent control leases poll their status, so they queue too.
    ...makeSshOwnerClientProductionAgentControlClient(queued),
    // An empty binding is the production request: the owner refuses it unless
    // its own installed-agent recipe exists, and a fixture owner refuses it too.
    openAgentProxy: () => agent({ kind: "openSshOwnerAgentProxy", binaryPath: "", sha256: "" }),
    agentProxyStatus: (lease, pid) =>
      agent({ kind: "proofAgentProxyStatus", lease: copyLease(lease), pid }),
    closeAgentProxy(lease, pid, request) {
      if (
        !Number.isInteger(request.timeoutMs) ||
        request.timeoutMs < 1 ||
        request.timeoutMs > 60_000
      )
        throw new SshOwnerClientOwnerError("invalidOperands");
      return agent({
        kind: "closeSshOwnerAgentProxy",
        lease: copyLease(lease),
        pid,
        terminate: request.terminate,
        timeoutMs: request.timeoutMs,
      });
    },
    openOpencode: (scope) =>
      opencode({
        kind: "proofOpencodeOpen",
        lease: randomBytes(PROOF_TOKEN_BYTES),
        serviceScope: {
          threadId: scope.threadId,
          sessionEpoch: scope.sessionEpoch,
          cwd: scope.cwd,
        },
      }),
    opencodeStatus: (lease) => opencode({ kind: "proofOpencodeStatus", lease: copyLease(lease) }),
    closeOpencode: (lease) => opencode({ kind: "proofOpencodeClose", lease: copyLease(lease) }),
    openOpencodeV2: (lease, scope) =>
      opencode({
        kind: "proofOpencodeOpen",
        lease: copyLease(lease),
        serviceScope: {
          threadId: scope.threadId,
          sessionEpoch: scope.sessionEpoch,
          cwd: scope.cwd,
          transport: "v2",
        },
      }),
    opencodeV2Status: (lease) => opencode({ kind: "proofOpencodeStatus", lease: copyLease(lease) }),
    closeOpencodeV2: (lease) => opencode({ kind: "proofOpencodeClose", lease: copyLease(lease) }),
    openGitUpload: (lease, workspaceRoot, repositoryPath) =>
      gitUpload({ kind: "gitUploadOpen", lease: copyLease(lease), workspaceRoot, repositoryPath }),
    gitUploadStatus: (lease) => gitUpload({ kind: "gitUploadStatus", lease: copyLease(lease) }),
    closeGitUpload: (lease) => gitUpload({ kind: "gitUploadClose", lease: copyLease(lease) }),
    openTerminalHookRelay: (lease) =>
      relay({ kind: "terminalHookRelayOpen", lease: copyLease(lease) }),
    terminalHookRelayStatus: (lease) =>
      relay({ kind: "terminalHookRelayStatus", lease: copyLease(lease) }),
    closeTerminalHookRelay: (lease) =>
      relay({ kind: "terminalHookRelayClose", lease: copyLease(lease) }),
  };
}
