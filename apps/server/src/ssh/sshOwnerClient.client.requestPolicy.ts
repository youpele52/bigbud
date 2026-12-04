import { isPreviewLeaseControl } from "./sshOwnerClient.codec.workspace.read.ts";
import { isTemplateMutation } from "../git/Layers/GitCore.ssh.owner.templates.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";

export function sshOwnerRequestPolicy(operation: SshOwnerClientOperation) {
  const workspaceWrite =
    operation.kind === "proofWorkspaceCreate" ||
    operation.kind === "proofWorkspaceWrite" ||
    operation.kind === "proofWorkspaceCreateDirectory" ||
    operation.kind === "proofWorkspaceDeleteEntry" ||
    operation.kind === "workspaceRename" ||
    operation.kind === "workspaceAppend" ||
    // E4c: every step but status may change the host's staged files or the target.
    (operation.kind === "workspacePatch" && operation.step !== "status") ||
    operation.kind === "proofWorkspaceWriteBegin" ||
    operation.kind === "proofWorkspaceWriteChunk" ||
    operation.kind === "proofWorkspaceWriteCommit" ||
    operation.kind === "proofWorkspaceWriteAbort" ||
    operation.kind === "proofGuardedWriteApply";
  const proofMutation =
    isPreviewLeaseControl(operation) ||
    workspaceWrite ||
    operation.kind === "proofDeploymentStageBegin" ||
    operation.kind === "proofDeploymentManifestPut" ||
    (operation.kind === "proofDeploymentAction" && deploymentActionMutates(operation.action)) ||
    operation.kind === "proofOpencodeOpen" ||
    operation.kind === "unlockSyntheticPosixPassword" ||
    operation.kind === "proofOpencodeClose" ||
    operation.kind === "gitUploadOpen" ||
    operation.kind === "gitUploadClose" ||
    operation.kind === "gitReceiveOpen" ||
    operation.kind === "gitReceiveClose" ||
    operation.kind === "terminalHookRelayOpen" ||
    operation.kind === "terminalHookRelayClose" ||
    operation.kind === "providerLeaseOpen" ||
    operation.kind === "providerLeaseClose" ||
    operation.kind === "credentialUnlockCommit" ||
    operation.kind === "credentialLock" ||
    operation.kind === "keyboardInteractiveBegin" ||
    operation.kind === "keyboardInteractiveAnswer" ||
    operation.kind === "keyboardInteractiveCancel" ||
    operation.kind === "ownerShutdown" ||
    // U27 step 4: an approval writes the owner's private approval store.
    operation.kind === "approveProxyCommand" ||
    operation.kind === "revokeProxyCommand" ||
    operation.kind === "runThreadShell" ||
    operation.kind === "runProviderWorkspaceShell" ||
    operation.kind === "runAcpCommand" ||
    operation.kind === "runAcpShell" ||
    operation.kind === "shellClose" ||
    operation.kind === "deploymentStepOpen" ||
    operation.kind === "deploymentStepCancel" ||
    operation.kind === "clientRelayLeaseOpen" ||
    operation.kind === "clientRelayLeaseClose" ||
    // U24: key provisioning, pin writes/removal and relay channels change state.
    operation.kind === "ensurePeerCoordinatorKey" ||
    operation.kind === "approvePeerPin" ||
    operation.kind === "revokePeerPin" ||
    operation.kind === "peerRelayOpen" ||
    operation.kind === "peerRelayClose" ||
    operation.kind === "proofWorkspaceModePublish" ||
    operation.kind === "proofGitTrackedPush" ||
    operation.kind === "openSshOwnerTerminal" ||
    operation.kind === "prepareSshOwnerTerminal" ||
    operation.kind === "cancelSshOwnerTerminalReservation" ||
    operation.kind === "closeSshOwnerTerminal" ||
    operation.kind === "proofTerminalInput" ||
    operation.kind === "proofTerminalResize" ||
    operation.kind === "openSshOwnerAgentProxy" ||
    operation.kind === "openSshOwnerClientRelay" ||
    operation.kind === "openSshOwnerCodex" ||
    operation.kind === "openSshOwnerPi" ||
    operation.kind === "openSshOwnerGitAdvertisement" ||
    operation.kind === "closeSshOwnerAgentProxy" ||
    (operation.kind === "proofAgentAction" && agentActionMutates(operation.action));
  const longWorkspaceOperation =
    workspaceWrite ||
    operation.kind === "workspacePatch" ||
    operation.kind === "proofWorkspaceRead" ||
    operation.kind === "proofWorkspaceSnapshot" ||
    operation.kind === "proofWorkspaceModeInspect" ||
    operation.kind === "proofWorkspaceModePublish" ||
    operation.kind === "proofGitTrackedPush" ||
    operation.kind === "proofWorkspaceIndex" ||
    operation.kind === "proofWorkspaceContentSearch" ||
    operation.kind === "proofDeploymentHostProbe" ||
    // The credential master's handshake (10 s ready bound) runs before the reply.
    operation.kind === "credentialUnlockCommit" ||
    // U26: a login step waits (10 s bound) for the next prompt or the ready master.
    operation.kind === "keyboardInteractiveBegin" ||
    operation.kind === "keyboardInteractiveAnswer" ||
    // Owner shutdown reaps every lease and master (each bounded) before it replies.
    operation.kind === "ownerShutdown" ||
    // U27 step 4: resolution hashes the executable and may run an approved Match exec (5 s).
    operation.kind === "inspectProxyCommand" ||
    operation.kind === "approveProxyCommand" ||
    operation.kind === "proofDeploymentCompletion" ||
    operation.kind === "proofDeploymentAction" ||
    // U24: a keyscan, key derivation or pinned dial runs before these reply.
    operation.kind === "ensurePeerCoordinatorKey" ||
    operation.kind === "inspectPeerHostKey" ||
    operation.kind === "approvePeerPin" ||
    operation.kind === "peerRelayOpen" ||
    (operation.kind === "proofWorkspaceGit" && operation.action !== "isInsideWorkTree");
  const grantTimeout = "pid" in operation ? 2_000 : undefined;
  const agentReply =
    operation.kind === "proofAgentAction" ? agentActionReplyTimeout(operation.action) : undefined;
  const deploymentReply =
    operation.kind === "proofDeploymentAction"
      ? deploymentActionTimeout(operation.action)
      : undefined;
  const deploymentStage =
    operation.kind === "proofDeploymentStageBegin" ||
    operation.kind === "proofDeploymentManifestPut";
  const replyTimeout =
    operation.kind === "closeSshOwnerAgentProxy"
      ? operation.timeoutMs + 2_000
      : agentReply !== undefined
        ? agentReply
        : deploymentReply !== undefined
          ? deploymentReply
          : deploymentStage
            ? 65_000
            : operation.kind === "proofWorkspaceGit" && isTemplateMutation(operation.action)
              ? 125_000
              : (grantTimeout ?? (longWorkspaceOperation ? "workspace" : undefined));
  return { proofMutation, grantTimeout, replyTimeout } as const;
}

/** Reattach is a read of a retained outcome; cancellation changes only this lease. */
function deploymentActionMutates(action: string): boolean {
  return action !== "reattach" && action !== "cancel";
}

/** Owner caps: fetch 5 min, publish 2 min, start 5 min, upload/reset 60 s, control 10 s. */
function deploymentActionTimeout(action: string): number | undefined {
  switch (action) {
    case "fetch":
      return 300_000;
    case "publish":
      return 120_000;
    case "start":
      return 300_000;
    case "archiveUpload":
    case "reset":
      return 60_000;
    case "cancel":
    case "reattach":
      return 10_000;
    default:
      return undefined;
  }
}

/** Only the owner's mutating verbs risk an unconfirmed remote effect. */
function agentActionMutates(action: string): boolean {
  return action !== "platformProbe" && action !== "status";
}

/** Owner caps: platform 8 s, status 15 s, install/update/remove 60 s, control 30 s. */
function agentActionReplyTimeout(action: string): number {
  switch (action) {
    case "platformProbe":
      return 10_000;
    case "status":
      return 17_000;
    case "install":
    case "update":
    case "remove":
      return 62_000;
    default:
      return 32_000;
  }
}
