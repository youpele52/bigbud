import {
  readSshOwnerOpencode,
  type SshOwnerOpencodeState,
} from "./sshOwnerClient.codec.opencode.ts";
import { readGitLeaseOutcome, type GitLeaseOutcome } from "./sshOwnerClient.codec.gitLease.ts";
import { readCredentialOrShutdownOutcome } from "./sshOwnerClient.codec.ownerShutdown.ts";
import { readTrustedTargetsOutcome } from "./sshOwnerClient.codec.trustedTargets.ts";
import { readProxyApprovalOutcome } from "./sshOwnerClient.codec.proxyApproval.ts";
import {
  readProviderLeaseOutcome,
  type ProviderLeaseOutcome,
} from "./sshOwnerClient.codec.providerLease.ts";
import { readShellLease, type ShellLeaseState } from "./sshOwnerClient.codec.shellLease.ts";
import {
  readBackendLeaseOutcome,
  type BackendLeaseOutcome,
} from "./sshOwnerClient.codec.backend.ts";
import type { ServerListRemoteFoldersResult } from "@bigbud/contracts/server/server.remoteFolders";

import {
  readGuardedWriteStage,
  readGuardedWriteResult,
  type GuardedWriteResult,
  type GuardedWriteStage,
} from "./sshOwnerClient.codec.guardedWrite.ts";
import { readWorkspaceFile } from "./sshOwnerClient.codec.workspaceFile.ts";
import {
  readWorkspaceEntryMutation,
  readWorkspaceWriteStage,
  type SshOwnerClientWorkspaceEntryMutation,
  type SshOwnerClientWorkspaceWriteStage,
} from "./sshOwnerClient.codec.workspace.mutation.ts";
import { decodeMessage } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import {
  readSshOwnerAgentProxyStatus,
  type SshOwnerAgentProxyStatus,
} from "./sshOwnerClient.codec.agentProxy.ts";
import {
  readWorkspaceGitResult,
  type SshOwnerClientWorkspaceGitResult,
} from "./sshOwnerClient.codec.git.ts";
import { readLaneOutcome, type LaneOutcome } from "./sshOwnerClient.codec.lane.ts";
import { readTrust, type SshOwnerClientTrust } from "./sshOwnerClient.codec.trust.ts";
import {
  boolValue,
  bytesValue,
  decodeOwnerError,
  decodeJumpStage,
  type JumpFailure,
  EMPTY,
  invalid,
  stringValue,
  uintValue,
} from "./sshOwnerClient.codec.wire.ts";
import {
  readWorkspaceContentMatches,
  readWorkspaceDirectory,
  readWorkspaceIndex,
  readWorkspaceSnapshot,
  type SshOwnerClientWorkspaceContentMatches,
  type SshOwnerClientWorkspaceDirectory,
  type SshOwnerClientWorkspaceFile,
  type SshOwnerClientWorkspaceIndex,
} from "./sshOwnerClient.codec.workspace.ts";

import {
  readDeploymentHostProbeResult,
  type SshOwnerDeploymentProbeResult,
} from "./sshOwnerClient.codec.deployment.ts";

import {
  readWorkspaceModeInspection,
  readWorkspaceModePublication,
  type SshOwnerWorkspaceModeInspection,
} from "./sshOwnerClient.codec.workspaceMode.ts";

import {
  readWorkspaceReadiness,
  type SshOwnerClientWorkspaceReadiness,
} from "./sshOwnerClient.codec.readiness.ts";
import {
  readSshOwnerAcpCommandResult,
  readSshOwnerShellResult,
  type SshOwnerAcpCommandResult,
  type SshOwnerShellResult,
} from "./sshOwnerClient.codec.shell.ts";
import {
  readSshOwnerAgentActionResult,
  type AgentActionResult,
} from "./sshOwnerClient.codec.agentAction.ts";
import {
  readPeerCoordinatorKey,
  readPeerHostKey,
  type PeerCoordinatorKeyMetadata,
  type PeerHostKeyMetadata,
} from "./sshOwnerClient.codec.peerEnrollment.ts";
import {
  readSshOwnerAliases,
  type SshOwnerClientAliasList,
} from "./sshOwnerClient.codec.aliases.ts";

export type { SshOwnerClientTerminal } from "./sshOwnerClient.codec.terminal.ts";
export type { SshOwnerClientTrust } from "./sshOwnerClient.codec.trust.ts";

const MAX_FOLDERS = 1_000;

export type SshOwnerClientConnection = { readonly state: "connected" | "disconnected" };

export type Outcome =
  | { kind: "error"; code: ReturnType<typeof decodeOwnerError>; jumpFailure?: JumpFailure }
  | { kind: "trust"; value: SshOwnerClientTrust }
  | { kind: "connection"; value: SshOwnerClientConnection }
  | { kind: "folders"; value: ServerListRemoteFoldersResult }
  | LaneOutcome
  | { kind: "proofWorkspaceFile"; value: SshOwnerClientWorkspaceFile }
  | { kind: "proofWorkspaceDirectory"; value: SshOwnerClientWorkspaceDirectory }
  | { kind: "proofWorkspaceReadiness"; value: SshOwnerClientWorkspaceReadiness }
  | { kind: "proofWorkspaceSnapshot"; value: string }
  | { kind: "proofWorkspaceIndex"; value: SshOwnerClientWorkspaceIndex }
  | { kind: "proofWorkspaceWritten" }
  | { kind: "proofWorkspaceCreateResult"; value: "created" | "alreadyExists" }
  | {
      kind: "proofWorkspaceEntryMutation";
      value: SshOwnerClientWorkspaceEntryMutation;
    }
  | {
      kind: "proofWorkspaceWriteStage";
      value: SshOwnerClientWorkspaceWriteStage;
    }
  | { kind: "proofGuardedWriteStage"; value: GuardedWriteStage }
  | { kind: "proofGuardedWriteResult"; value: GuardedWriteResult }
  | { kind: "proofWorkspaceContentMatches"; value: SshOwnerClientWorkspaceContentMatches }
  | { kind: "proofHealth"; value: boolean }
  | { kind: "proofWorkspaceGit"; value: SshOwnerClientWorkspaceGitResult }
  | { kind: "proofDeploymentHostResult"; value: SshOwnerDeploymentProbeResult }
  | { kind: "proofPiVersion"; value: SshOwnerClientWorkspaceGitResult }
  | { kind: "proofCodexVersion"; value: SshOwnerClientWorkspaceGitResult }
  | { kind: "proofAgentProxy"; value: SshOwnerAgentProxyStatus }
  | { kind: "proofWorkspaceModeInspection"; value: SshOwnerWorkspaceModeInspection }
  | {
      kind: "proofWorkspaceModePublication";
      value: ReturnType<typeof readWorkspaceModePublication>;
    }
  | { kind: "proofGitTrackedPush"; value: SshOwnerTrackedPushStatus }
  | { kind: "proofOpencode"; value: SshOwnerOpencodeState }
  | GitLeaseOutcome
  | ProviderLeaseOutcome
  | ReturnType<
      | typeof readCredentialOrShutdownOutcome
      | typeof readTrustedTargetsOutcome
      | typeof readProxyApprovalOutcome
    >
  | BackendLeaseOutcome
  | { kind: "shell"; value: ShellLeaseState }
  | { kind: "proofThreadShell"; value: SshOwnerShellResult }
  | { kind: "proofProviderShell"; value: SshOwnerShellResult }
  | { kind: "proofAcpCommand"; value: SshOwnerAcpCommandResult }
  | { kind: "proofAgentAction"; value: AgentActionResult }
  | { kind: "proofPeerCoordinatorKey"; value: PeerCoordinatorKeyMetadata }
  | { kind: "proofPeerHostKey"; value: PeerHostKeyMetadata }
  | { kind: "proofAliases"; value: SshOwnerClientAliasList }
  | { kind: "proofSyntheticPosixPasswordUnlocked" };

import {
  readSshOwnerTrackedPushStatus,
  type SshOwnerTrackedPushStatus,
} from "./sshOwnerClient.codec.trackedPush.ts";

function readJumpFailure(bytes: Uint8Array): JumpFailure {
  let leg: number | undefined;
  let stage: JumpFailure["stage"] | undefined;
  decodeMessage(bytes, (number, wire, reader) => {
    if (number === 1) {
      if (leg !== undefined) return invalid();
      leg = uintValue(wire, reader);
      if (leg > 5) return invalid();
    } else if (number === 2) {
      if (stage !== undefined) return invalid();
      stage = decodeJumpStage(uintValue(wire, reader));
    } else reader.skip(wire);
  });
  return { leg: leg ?? 0, stage: stage ?? invalid() };
}

export function readReply(bytes: Uint8Array) {
  let requestId = EMPTY;
  let ownerEpoch = EMPTY;
  let generation = EMPTY;
  let outcome: Outcome | undefined;
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1) requestId = bytesValue(wire, reader);
    else if (field === 2) ownerEpoch = bytesValue(wire, reader);
    else if (field === 3) generation = bytesValue(wire, reader);
    else if (field >= 10) {
      if (outcome !== undefined) return invalid();
      outcome = readOutcome(field, bytesValue(wire, reader));
    } else reader.skip(wire);
  });
  return {
    kind: "reply" as const,
    requestId,
    ownerEpoch,
    generation,
    outcome: outcome ?? invalid(),
  };
}

export const readOutcome = (field: number, bytes: Uint8Array): Outcome => {
  switch (field) {
    case 10: {
      let code = 0;
      let jumpFailure: JumpFailure | undefined;
      decodeMessage(bytes, (number, wire, reader) => {
        if (number === 1) code = uintValue(wire, reader);
        else if (number === 2) {
          if (jumpFailure !== undefined) return invalid();
          jumpFailure = readJumpFailure(bytesValue(wire, reader));
        } else reader.skip(wire);
      });
      return { kind: "error", code: decodeOwnerError(code), ...(jumpFailure && { jumpFailure }) };
    }
    case 11:
      return { kind: "trust", value: readTrust(bytes) };
    case 12: {
      let state = 0;
      decodeMessage(bytes, (number, wire, reader) => {
        if (number === 1) state = uintValue(wire, reader);
        else reader.skip(wire);
      });
      if (state !== 1 && state !== 2) return invalid();
      return { kind: "connection", value: { state: state === 1 ? "connected" : "disconnected" } };
    }
    case 13: {
      let path = "",
        homePath = "",
        truncated: boolean | undefined;
      const folders: Array<{ name: string; isGitRepo: boolean }> = [];
      decodeMessage(bytes, (number, wire, reader) => {
        if (number === 1) path = stringValue(wire, reader);
        else if (number === 2) {
          if (folders.length === MAX_FOLDERS) return invalid();
          let name = "",
            isGitRepo = false;
          decodeMessage(bytesValue(wire, reader), (field, type, entry) => {
            if (field === 1) name = stringValue(type, entry);
            else if (field === 2) isGitRepo = boolValue(type, entry);
            else entry.skip(type);
          });
          if (!name.trim()) return invalid();
          folders.push({ name, isGitRepo });
        } else if (number === 3) homePath = stringValue(wire, reader);
        else if (number === 4) truncated = boolValue(wire, reader);
        else reader.skip(wire);
      });
      if (!path.trim() || !homePath.trim() || truncated === undefined) return invalid();
      return { kind: "folders", value: { path, homePath, folders, truncated } };
    }
    case 14:
    case 23:
    case 25:
    case 26:
    case 71:
    case 72:
    case 73:
    case 74:
    case 101:
    case 120:
      return readLaneOutcome(field, bytes);
    case 15:
      return { kind: "proofWorkspaceFile", value: readWorkspaceFile(bytes) };
    case 16:
      return { kind: "proofWorkspaceDirectory", value: readWorkspaceDirectory(bytes) };
    case 17:
      return { kind: "proofWorkspaceSnapshot", value: readWorkspaceSnapshot(bytes) };
    case 18:
      return { kind: "proofWorkspaceIndex", value: readWorkspaceIndex(bytes) };
    case 19:
      return bytes.length === 0 ? { kind: "proofWorkspaceWritten" } : invalid();
    case 20:
      return { kind: "proofWorkspaceContentMatches", value: readWorkspaceContentMatches(bytes) };
    case 21: {
      let reachable: boolean | undefined;
      decodeMessage(bytes, (number, wire, reader) => {
        if (number === 1) {
          if (reachable !== undefined) return invalid();
          reachable = boolValue(wire, reader);
        } else reader.skip(wire);
      });
      return { kind: "proofHealth", value: reachable ?? false };
    }
    case 22:
      return { kind: "proofWorkspaceGit", value: readWorkspaceGitResult(bytes) };
    case 24:
      return { kind: "proofAgentProxy", value: readSshOwnerAgentProxyStatus(bytes) };
    case 27:
      return { kind: "proofDeploymentHostResult", value: readDeploymentHostProbeResult(bytes) };
    case 29:
      return { kind: "proofPiVersion", value: readWorkspaceGitResult(bytes) };
    case 28:
      return { kind: "proofCodexVersion", value: readWorkspaceGitResult(bytes) };
    case 30:
      return { kind: "proofWorkspaceModeInspection", value: readWorkspaceModeInspection(bytes) };
    case 35:
      return { kind: "proofWorkspaceReadiness", value: readWorkspaceReadiness(bytes) };
    case 36:
      return { kind: "proofGuardedWriteStage", value: readGuardedWriteStage(bytes) };
    case 37:
      return { kind: "proofGuardedWriteResult", value: readGuardedWriteResult(bytes) };
    case 38: {
      // The only canonical encodings are one empty selected outcome.
      if (bytes.length !== 2 || bytes[1] !== 0) return invalid();
      if (bytes[0] === 0x0a) return { kind: "proofWorkspaceCreateResult", value: "created" };
      if (bytes[0] === 0x12) return { kind: "proofWorkspaceCreateResult", value: "alreadyExists" };
      return invalid();
    }
    case 39:
      return { kind: "proofWorkspaceEntryMutation", value: readWorkspaceEntryMutation(bytes) };
    case 40:
      return { kind: "proofWorkspaceWriteStage", value: readWorkspaceWriteStage(bytes) };
    case 41:
      return { kind: "proofThreadShell", value: readSshOwnerShellResult(bytes) };
    case 42:
      return { kind: "proofProviderShell", value: readSshOwnerShellResult(bytes) };
    case 43:
      return { kind: "proofAcpCommand", value: readSshOwnerAcpCommandResult(bytes) };
    case 44:
      return { kind: "proofAgentAction", value: readSshOwnerAgentActionResult(bytes) };
    case 45:
      return { kind: "proofPeerCoordinatorKey", value: readPeerCoordinatorKey(bytes) };
    case 46:
      return { kind: "proofPeerHostKey", value: readPeerHostKey(bytes) };
    case 49:
      return { kind: "proofAliases", value: readSshOwnerAliases(bytes) };
    case 34:
      return bytes.length === 0 ? { kind: "proofSyntheticPosixPasswordUnlocked" } : invalid();
    // C15 / W2 T-xfer: reserved transfer outcomes; no product caller accepts one in S1-S4.
    case 47:
    case 48:
      return invalid();
    case 33:
      return { kind: "proofOpencode", value: readSshOwnerOpencode(bytes) };
    case 50:
    case 66:
    case 121: // Direct SSH terminal hook relay lease.
      return readGitLeaseOutcome(field, bytes);
    case 51:
    case 52:
      return readProviderLeaseOutcome(field, bytes);
    case 106: // In-app credentials (106–107, 113) and the owner shutdown report (108).
    case 107:
    case 108:
    case 113:
      return readCredentialOrShutdownOutcome(field, bytes);
    case 56:
      return { kind: "shell", value: readShellLease(bytes) };
    case 61:
    case 62:
    case 76: // U24 peer enrollment and relay replies (76–79).
    case 77:
    case 78:
    case 79:
    case 81: // U25 remote-agent control and installed-agent proxy lease states.
    case 82:
      return readBackendLeaseOutcome(field, bytes);
    case 32:
      return { kind: "proofGitTrackedPush", value: readSshOwnerTrackedPushStatus(bytes) };
    case 31:
      return { kind: "proofWorkspaceModePublication", value: readWorkspaceModePublication(bytes) };
    case 111: // U27 step 4 / U32 proxy approvals (111–112).
    case 112:
      return readProxyApprovalOutcome(field, bytes);
    default: // Owner-wide verified-target record (116); anything else is invalid.
      return readTrustedTargetsOutcome(field, bytes);
  }
};
