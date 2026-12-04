import { type TrustOperation, writeTrustOperation } from "./sshOwnerClient.codec.trust.ts";
import {
  writeSshOwnerProviderScope,
  type SshOwnerProviderProbeOperation,
} from "./sshOwnerClient.codec.provider.ts";
import { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import {
  writeSshOwnerAgentProxy,
  type SshOwnerAgentProxyOperation,
} from "./sshOwnerClient.codec.agentProxy.ts";
import {
  writeWorkspaceGit,
  type SshOwnerWorkspaceGitOperation,
} from "./sshOwnerClient.codec.git.ts";
import {
  writeDeploymentHostProbe,
  writeSshOwnerDeploymentAction,
  writeSshOwnerStageBegin,
  writeSshOwnerManifestPut,
  type SshOwnerDeploymentActionOperation,
  type SshOwnerDeploymentManifestOperation,
  type SshOwnerDeploymentStageOperation,
  type SshOwnerDeploymentProbeOperation,
  type SshOwnerDeploymentCompletionOperation,
} from "./sshOwnerClient.codec.deployment.ts";
import {
  writeSshOwnerTrackedPush,
  type SshOwnerTrackedPushOperation,
} from "./sshOwnerClient.codec.trackedPush.ts";
import {
  writeSshOwnerOpencode,
  type SshOwnerOpencodeOperation,
} from "./sshOwnerClient.codec.opencode.ts";
import { writeGitLease, type GitLeaseOperation } from "./sshOwnerClient.codec.gitLease.ts";
import {
  isCredentialOperation,
  writeCredential,
  type CredentialOperation,
} from "./sshOwnerClient.codec.credential.ts";
import {
  isOwnerWideOperation,
  writeOwnerWide,
  type OwnerWideOperation,
} from "./sshOwnerClient.codec.ownerShutdown.ts";
import {
  writeProviderLease,
  type ProviderLeaseOperation,
} from "./sshOwnerClient.codec.providerLease.ts";
import { writeShellLease, type ShellLeaseOperation } from "./sshOwnerClient.codec.shellLease.ts";
import { writeBackendLease, type BackendLeaseOperation } from "./sshOwnerClient.codec.backend.ts";
import {
  writeGuardedWriteOperation,
  type GuardedWriteOperation,
} from "./sshOwnerClient.codec.guardedWrite.ts";
import {
  isLaneOperation,
  writeLaneOperation,
  type LaneOperation,
} from "./sshOwnerClient.codec.lane.ts";
export type {
  SshOwnerTargetDescriptorInput,
  TARGET_DESCRIPTOR_LIMITS,
} from "./sshOwnerClient.codec.target.ts";
import { EMPTY, message } from "./sshOwnerClient.codec.wire.ts";
import {
  writeWorkspaceContentSearch,
  writeWorkspaceList,
  writeWorkspaceRead,
  writeWorkspaceRoot,
  writeWorkspaceWrite,
  type SshOwnerWorkspaceContentSearchOperation,
  type SshOwnerWorkspaceIndexOperation,
  type SshOwnerWorkspaceListOperation,
  type SshOwnerWorkspaceReadOperation,
  type SshOwnerWorkspaceSnapshotOperation,
  type SshOwnerWorkspaceWriteOperation,
} from "./sshOwnerClient.codec.workspace.ts";
import {
  writeWorkspaceCreateDirectory,
  writeWorkspaceDeleteEntry,
  writeWorkspaceWriteStage,
  type SshOwnerWorkspaceCreateDirectoryOperation,
  type SshOwnerWorkspaceDeleteEntryOperation,
  type SshOwnerWorkspaceWriteStageOperation,
} from "./sshOwnerClient.codec.workspace.mutation.ts";
import {
  writeWorkspaceModeInspect,
  writeWorkspaceModePublish,
  type SshOwnerWorkspaceModeInspectOperation,
  type SshOwnerWorkspaceModePublishOperation,
} from "./sshOwnerClient.codec.workspaceMode.ts";
import {
  writeSshOwnerAgentAction,
  type SshOwnerAgentActionOperation,
} from "./sshOwnerClient.codec.agentAction.ts";
import { refuseReservedTransferOperation } from "./sshOwnerClient.codec.transfer.ts";
import {
  writeTargetDescriptor,
  type SshOwnerTargetDescriptorInput,
} from "./sshOwnerClient.codec.target.ts";

export type {
  SshOwnerClientConnection,
  SshOwnerClientTrust,
} from "./sshOwnerClient.codec.outcome.ts";
export {
  decodeOwnerError,
  SshOwnerClientOwnerError,
  PROOF_TOKEN_BYTES,
  type SshOwnerClientOwnerErrorCode,
} from "./sshOwnerClient.codec.wire.ts";

export { encodeStorageResult, encodeStorageSnapshot } from "./sshOwnerClient.codec.storage.ts";
export { decodeOwnerFrame, type Frame } from "./sshOwnerClient.codec.decode.ts";

export const OWNER_MAJOR = 1;
export const OWNER_MINOR = 0;

export type SshOwnerClientOperation =
  | { readonly kind: "connect" | "disconnect" | "proofSampleHealth" }
  | TrustOperation
  | { readonly kind: "listFolders"; readonly path?: string | undefined }
  | { readonly kind: "listAliases" }
  | LaneOperation
  | SshOwnerWorkspaceReadOperation
  | SshOwnerWorkspaceListOperation
  | SshOwnerWorkspaceSnapshotOperation
  | SshOwnerWorkspaceIndexOperation
  | { readonly kind: "proofWorkspaceReadiness"; readonly workspaceRoot: string }
  | SshOwnerWorkspaceWriteOperation
  | SshOwnerWorkspaceCreateDirectoryOperation
  | SshOwnerWorkspaceDeleteEntryOperation
  | SshOwnerWorkspaceWriteStageOperation
  | GuardedWriteOperation
  | SshOwnerWorkspaceContentSearchOperation
  | SshOwnerWorkspaceGitOperation
  | SshOwnerAgentProxyOperation
  | SshOwnerProviderProbeOperation
  | SshOwnerDeploymentProbeOperation
  | SshOwnerDeploymentCompletionOperation
  | SshOwnerDeploymentStageOperation
  | SshOwnerDeploymentManifestOperation
  | SshOwnerDeploymentActionOperation
  | SshOwnerWorkspaceModeInspectOperation
  | SshOwnerWorkspaceModePublishOperation
  | SshOwnerTrackedPushOperation
  | SshOwnerOpencodeOperation
  | GitLeaseOperation
  | ProviderLeaseOperation
  | CredentialOperation
  | OwnerWideOperation
  | ShellLeaseOperation
  | BackendLeaseOperation
  | { readonly kind: "unlockSyntheticPosixPassword" }
  | SshOwnerAgentActionOperation;

export interface SshOwnerClientRequest {
  readonly requestId: Uint8Array;
  readonly ownerEpoch: Uint8Array;
  readonly generation: Uint8Array;
  readonly targetId: string;
  /** W3.7 per-target admission; absent for the single pinned fixture target. */
  readonly target?: SshOwnerTargetDescriptorInput;
  readonly operation: SshOwnerClientOperation;
}

/** Hello fields 1–3; shared with the attachment handshake encoder. */
export function writeHelloFields(writer: WireWriter, profileBinding: Uint8Array, major: number) {
  writer.fieldUint(1, major);
  writer.fieldUint(2, OWNER_MINOR);
  writer.fieldBytes(3, profileBinding);
}

export const encodeHello = (profileBinding: Uint8Array, major: number, capability?: Uint8Array) =>
  message(1, (writer) => {
    writeHelloFields(writer, profileBinding, major);
    if (capability !== undefined) writer.fieldBytes(4, capability);
  });

export const encodeRequest = (request: SshOwnerClientRequest, grant?: Uint8Array) =>
  message(grant === undefined ? 5 : 3, (writer) => {
    const { requestId, ownerEpoch, generation, targetId, target, operation } = request;
    // C15 / W2 T-xfer: reserved transfer verbs are fixture-only and cannot be
    // emitted by the product encoder, even from a cast operation value.
    refuseReservedTransferOperation(operation);
    writer.fieldBytes(1, requestId);
    writer.fieldBytes(2, ownerEpoch);
    writer.fieldBytes(3, generation);
    writer.fieldString(4, targetId);
    if (grant !== undefined) writer.fieldBytes(5, grant);
    if (target !== undefined) writeTargetDescriptor(writer, target);
    const operands = new WireWriter();
    // Terminal verbs and session-FS entry verbs (W2 T-term / T-files) share one writer.
    if (isLaneOperation(operation)) return writeLaneOperation(writer, operands, operation);
    switch (operation.kind) {
      case "inspectTrust":
      case "approveTrust":
        writeTrustOperation(writer, operands, operation);
        break;
      case "connect":
        writer.fieldRepeatedMessage(12, EMPTY);
        break;
      case "disconnect":
        writer.fieldRepeatedMessage(13, EMPTY);
        break;
      case "listFolders":
        if (operation.path !== undefined) operands.fieldRepeatedString(1, operation.path);
        writer.fieldRepeatedMessage(14, operands.finish());
        break;
      case "listAliases":
        writer.fieldRepeatedMessage(76, EMPTY);
        break;
      case "probeSshOwnerPi":
      case "probeSshOwnerCodex":
        writeSshOwnerProviderScope(operands, operation);
        writer.fieldRepeatedMessage(
          operation.kind === "probeSshOwnerCodex" ? 38 : 40,
          operands.finish(),
        );
        break;
      case "openSshOwnerGitAdvertisement":
      case "openSshOwnerPi":
      case "openSshOwnerCodex":
      case "openSshOwnerClientRelay":
      case "openSshOwnerAgentProxy":
      case "proofAgentProxyStatus":
      case "closeSshOwnerAgentProxy":
        writeSshOwnerAgentProxy(writer, operands, operation);
        break;
      case "proofWorkspaceRead":
        writeWorkspaceRead(operands, operation);
        writer.fieldRepeatedMessage(18, operands.finish());
        break;
      case "proofWorkspaceList":
      case "proofWorkspaceSnapshot":
        writeWorkspaceList(operands, operation);
        writer.fieldRepeatedMessage(
          operation.kind === "proofWorkspaceList" ? 19 : 20,
          operands.finish(),
        );
        break;
      case "proofWorkspaceIndex":
      case "proofWorkspaceReadiness":
        writeWorkspaceRoot(operands, operation);
        writer.fieldRepeatedMessage(
          operation.kind === "proofWorkspaceIndex" ? 21 : 54,
          operands.finish(),
        );
        break;
      case "proofGuardedWriteBegin":
      case "proofGuardedWriteChunk":
      case "proofGuardedWriteCommit":
      case "proofGuardedWriteAbort":
      case "proofGuardedWriteApply":
        writeGuardedWriteOperation(writer, operation);
        break;
      case "proofWorkspaceCreate":
      case "proofWorkspaceWrite":
        writeWorkspaceWrite(operands, operation);
        writer.fieldRepeatedMessage(
          operation.kind === "proofWorkspaceCreate" ? 60 : 22,
          operands.finish(),
        );
        break;
      case "proofWorkspaceCreateDirectory":
        writeWorkspaceCreateDirectory(operands, operation);
        writer.fieldRepeatedMessage(61, operands.finish());
        break;
      case "proofWorkspaceDeleteEntry":
        writeWorkspaceDeleteEntry(operands, operation);
        writer.fieldRepeatedMessage(62, operands.finish());
        break;
      case "proofWorkspaceWriteBegin":
      case "proofWorkspaceWriteChunk":
      case "proofWorkspaceWriteCommit":
      case "proofWorkspaceWriteAbort": {
        writeWorkspaceWriteStage(operands, operation);
        const field = {
          proofWorkspaceWriteBegin: 63,
          proofWorkspaceWriteChunk: 64,
          proofWorkspaceWriteCommit: 65,
          proofWorkspaceWriteAbort: 66,
        }[operation.kind];
        writer.fieldRepeatedMessage(field, operands.finish());
        break;
      }
      case "proofWorkspaceContentSearch":
        writeWorkspaceContentSearch(operands, operation);
        writer.fieldRepeatedMessage(23, operands.finish());
        break;
      case "proofSampleHealth":
        writer.fieldRepeatedMessage(24, EMPTY);
        break;
      case "unlockSyntheticPosixPassword":
        writer.fieldRepeatedMessage(53, EMPTY);
        break;
      case "proofOpencodeOpen":
      case "proofOpencodeStatus":
      case "proofOpencodeClose":
        writeSshOwnerOpencode(writer, operation);
        break;
      case "gitUploadOpen":
      case "gitUploadStatus":
      case "gitUploadClose":
      case "gitReceiveOpen":
      case "gitReceiveStatus":
      case "gitReceiveClose":
      case "terminalHookRelayOpen":
      case "terminalHookRelayStatus":
      case "terminalHookRelayClose":
        writeGitLease(writer, operation);
        break;
      case "providerProbe":
      case "providerLeaseOpen":
      case "providerLeaseStatus":
      case "providerLeaseClose":
        writeProviderLease(writer, operation);
        break;
      case "runThreadShell":
      case "runProviderWorkspaceShell":
      case "runAcpCommand":
      case "runAcpShell":
      case "shellStatus":
      case "shellClose":
        writeShellLease(writer, operation);
        break;
      case "proofGitTrackedPush":
        writeSshOwnerTrackedPush(operands, operation);
        writer.fieldRepeatedMessage(49, operands.finish());
        break;
      case "proofWorkspaceModePublish":
        writeWorkspaceModePublish(operands, operation);
        writer.fieldRepeatedMessage(48, operands.finish());
        break;
      case "proofWorkspaceModeInspect":
        writeWorkspaceModeInspect(operands, operation);
        writer.fieldRepeatedMessage(47, operands.finish());
        break;
      case "proofDeploymentManifestPut":
        writeSshOwnerManifestPut(operands, operation);
        writer.fieldRepeatedMessage(46, operands.finish());
        break;
      case "proofDeploymentStageBegin":
        writeSshOwnerStageBegin(operands, operation);
        writer.fieldRepeatedMessage(44, operands.finish());
        break;
      case "proofDeploymentAction":
        writeSshOwnerDeploymentAction(operands, operation);
        writer.fieldRepeatedMessage(73, operands.finish());
        break;
      case "proofDeploymentCompletion":
      case "proofDeploymentHostProbe":
        writeDeploymentHostProbe(operands, operation);
        writer.fieldRepeatedMessage(
          operation.kind === "proofDeploymentHostProbe" ? 35 : 36,
          operands.finish(),
        );
        break;
      case "proofWorkspaceGit":
        writeWorkspaceGit(operands, operation);
        writer.fieldRepeatedMessage(25, operands.finish());
        break;
      case "proofAgentAction":
        writeSshOwnerAgentAction(writer, operands, operation);
        break;
      default: // T-backend leases (100-105); credentials (190-193); owner-wide (194, 210).
        if (isCredentialOperation(operation)) writeCredential(writer, operation);
        else if (isOwnerWideOperation(operation)) writeOwnerWide(writer, operation);
        else writeBackendLease(writer, operation);
    }
  });
