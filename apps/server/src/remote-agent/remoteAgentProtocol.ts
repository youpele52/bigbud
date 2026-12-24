import type { RemoteAgentPtyFrame } from "./remoteAgentProtocol.pty.ts";
import type { RemoteAgentTerminalHostFrame } from "./remoteAgentProtocol.terminalHost.ts";
import type { RemoteAgentWorkspaceWatchFrame } from "./remoteAgentProtocol.workspaceWatch.ts";
import type { RemoteAgentPasteStagingFrame } from "./remoteAgentProtocol.pasteStaging.ts";
import type { RemoteAgentSearchFrame } from "./remoteAgentProtocol.search.ts";
import type { RemoteAgentWritePatchFrame } from "./remoteAgentProtocol.writePatch.ts";
import type { RemoteAgentTransferFrame } from "./remoteAgentProtocol.transfer.ts";
import type { RemoteAgentTerminalAgentFrame } from "./remoteAgentProtocol.terminalAgent.ts";
export {
  REMOTE_AGENT_TRANSFER_CAPABILITY,
  REMOTE_AGENT_TRANSFER_FRAME,
} from "./remoteAgentProtocol.transfer.ts";
export type { RemoteAgentTransferFrame } from "./remoteAgentProtocol.transfer.ts";
import type { ScopedCreateFrame } from "./remoteAgentProtocol.scopedCreate.ts";
import type { ScopedListFrame } from "./remoteAgentProtocol.scopedList.ts";
import type { ScopedMetadataFrame } from "./remoteAgentProtocol.scopedMetadata.ts";
import type { ScopedCopyFrame } from "./remoteAgentProtocol.scopedCopy.ts";
import type { ScopedPublicationFrame } from "./remoteAgentProtocol.scopedPublication.ts";
import type { ScopedReadFrame } from "./remoteAgentProtocol.scopedRead.ts";
import type { RemoteAgentWriteReceiptFrame } from "./remoteAgentProtocol.writeReceipt.ts";
import type { RemoteAgentEntryMutationFrame } from "./remoteAgentProtocol.entryMutation.ts";
import type { RemoteAgentResourceCleanupFrame } from "./remoteAgentProtocol.resourceCleanup.ts";
import type { RemoteAgentServiceLeaseFrame } from "./remoteAgentProtocol.serviceLease.ts";
import type { RemoteAgentControlFrame } from "./remoteAgentProtocol.control.ts";
import type {
  RemoteAgentHelloProcessFields,
  RemoteAgentPtyLifecycleFrame,
} from "./remoteAgentProtocol.ptyLifecycle.ts";
import type {
  RemoteAgentContentMatch,
  RemoteAgentContentSearchRequest,
  RemoteAgentContentSearchResponse,
  RemoteAgentFilenameSearchRequest,
  RemoteAgentFilenameSearchResponse,
} from "./remoteAgentProtocol.workspaceSearch.ts";
export type {
  RemoteAgentContentMatch,
  RemoteAgentContentSearchRequest,
  RemoteAgentContentSearchResponse,
  RemoteAgentFilenameSearchRequest,
  RemoteAgentFilenameSearchResponse,
} from "./remoteAgentProtocol.workspaceSearch.ts";
export type {
  RemoteAgentSupervisorShutdownRequest,
  RemoteAgentSupervisorShutdownResponse,
} from "./remoteAgentProtocol.control.ts";
export const REMOTE_AGENT_PROTOCOL_MAJOR = 1;
export const REMOTE_AGENT_PROTOCOL_MINOR = 12;
export const REMOTE_AGENT_DEFAULT_MAX_FRAME_BYTES = 1024 * 1024;
export interface RemoteAgentClientHello {
  readonly protocolMajor: number;
  readonly protocolMinor: number;
  readonly clientInstanceId: string;
  readonly connectionId: string;
  readonly serverNonce: string;
  readonly maxFrameBytes: number;
}

export interface RemoteAgentCapability {
  readonly name: string;
  readonly major: number;
  readonly minor: number;
}

export interface RemoteAgentHello extends RemoteAgentHelloProcessFields {
  readonly protocolMajor: number;
  readonly protocolMinor: number;
  readonly agentVersion: string;
  readonly buildDigest: string;
  readonly os: string;
  readonly architecture: string;
  readonly agentInstanceId: string;
  readonly agentEpoch: string;
  readonly capabilities: ReadonlyArray<RemoteAgentCapability>;
  readonly maxFrameBytes: number;
  readonly maxOperationOutputBytes: number;
  readonly maxJournalBytes: number;
}

export interface RemoteAgentDiagnosticRequest {
  readonly requestId: string;
  readonly operationId: string;
  readonly requestDigest: Uint8Array;
  readonly workspaceHandle: string;
  readonly deadlineUnixMs: number;
  readonly kind: string;
}

export interface RemoteAgentDiagnosticResponse {
  readonly requestId: string;
  readonly operationId: string;
  readonly accepted: boolean;
  readonly terminal: boolean;
  readonly message: string;
}

export interface RemoteAgentCancelRequest {
  readonly requestId: string;
  readonly operationId: string;
}

export interface RemoteAgentCancelResponse {
  readonly requestId: string;
  readonly operationId: string;
  readonly cancelled: boolean;
  readonly terminal: boolean;
  readonly detail: string;
}

export interface RemoteAgentProtocolError {
  readonly requestId: string;
  readonly code: string;
  readonly message: string;
}

export interface RemoteAgentWorkspaceOpenRequest {
  readonly requestId: string;
  readonly workspaceHandle: string;
  readonly root: string;
}

export interface RemoteAgentWorkspaceOpenResponse {
  readonly requestId: string;
  readonly workspaceHandle: string;
  readonly accepted: boolean;
  readonly errorCode: string;
  readonly errorMessage: string;
}

export interface RemoteAgentReadFileRequest {
  readonly requestId: string;
  readonly operationId: string;
  readonly requestDigest: Uint8Array;
  readonly workspaceHandle: string;
  readonly path: string;
  readonly offset: number;
  readonly maxBytes: number;
  /** E4b full read (`workspace.read-full`) lease id, and a request to drop that lease. */
  readonly readLease?: string;
  readonly releaseLease?: boolean;
  /** E4d: the raw path of a non-UTF-8 name (read only); `path` is then empty. */
  readonly pathBytes?: Uint8Array;
}

export interface RemoteAgentReadFileResponse {
  readonly requestId: string;
  readonly operationId: string;
  readonly terminal: boolean;
  readonly bytes: Uint8Array;
  readonly totalBytes: number;
  readonly truncated: boolean;
  readonly errorCode: string;
  readonly errorMessage: string;
  /** Host-side write check for a whole-file read; absent from older agents (E4a). */
  readonly fileWritable?: boolean;
  readonly folderWritable?: boolean;
  /** Full read only: the file's mtime in milliseconds when this part was read. */
  readonly modifiedUnixMs?: number;
  /** Full read, final part only: SHA-256 (hex) of every byte the agent's lease served. */
  readonly sha256?: string;
}

export interface RemoteAgentDirectoryEntry {
  readonly path: string;
  readonly isDirectory: boolean;
  readonly isFile: boolean;
  readonly sizeBytes: number;
  readonly modifiedUnixMs?: number;
  /** `path` ends in a lossless escape of a non-UTF-8 name; list it read only, never open it. */
  readonly nameNotUtf8?: boolean;
}

export interface RemoteAgentListDirectoryRequest {
  readonly requestId: string;
  readonly operationId: string;
  readonly requestDigest: Uint8Array;
  readonly workspaceHandle: string;
  readonly path: string;
}

export interface RemoteAgentListDirectoryResponse {
  readonly requestId: string;
  readonly operationId: string;
  readonly terminal: boolean;
  readonly entries: ReadonlyArray<RemoteAgentDirectoryEntry>;
  readonly errorCode: string;
  readonly errorMessage: string;
}

export interface RemoteAgentWriteFileRequest {
  readonly requestId: string;
  readonly operationId: string;
  readonly requestDigest: Uint8Array;
  readonly workspaceHandle: string;
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly expectedSha256: string;
  /** Exclusive create; only for agents advertising `workspace.write-create-only`. */
  readonly createOnly: boolean;
}

export interface RemoteAgentWriteFileResponse {
  readonly requestId: string;
  readonly operationId: string;
  readonly terminal: boolean;
  readonly writtenBytes: number;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly currentSha256: string;
}

export interface RemoteAgentProcessRequest {
  readonly requestId: string;
  readonly operationId: string;
  readonly requestDigest: Uint8Array;
  readonly workspaceHandle: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly environment?: ReadonlyArray<RemoteAgentProcessEnvironment>;
  readonly stdin?: Uint8Array;
}

export interface RemoteAgentProcessEnvironment {
  readonly name: string;
  readonly value: string;
}

export interface RemoteAgentProcessAccepted {
  readonly requestId: string;
  readonly operationId: string;
  readonly accepted: boolean;
  readonly duplicate: boolean;
  readonly errorCode: string;
  readonly errorMessage: string;
}

export interface RemoteAgentProcessOutput {
  readonly operationId: string;
  readonly sequence: number;
  readonly stream: "stdout" | "stderr";
  readonly bytes: Uint8Array;
}

export interface RemoteAgentProcessCompleted {
  readonly requestId: string;
  readonly operationId: string;
  readonly state: string;
  readonly hasExitCode: boolean;
  readonly exitCode: number;
  readonly outputTruncated: boolean;
  readonly errorCode: string;
  readonly errorMessage: string;
}

export interface RemoteAgentProcessAttachRequest {
  readonly requestId: string;
  readonly operationId: string;
  readonly afterSequence: number;
}

export interface RemoteAgentProcessOutputAck {
  readonly requestId: string;
  readonly operationId: string;
  readonly acknowledgedSequence: number;
}

export interface RemoteAgentProcessAckResponse {
  readonly requestId: string;
  readonly operationId: string;
  readonly accepted: boolean;
  readonly errorCode: string;
  readonly errorMessage: string;
}

export interface RemoteAgentProcessAttachResponse {
  readonly requestId: string;
  readonly operationId: string;
  readonly state: string;
  readonly nextSequence: number;
  readonly firstRetainedSequence: number;
}

export type {
  RemoteAgentPtyAttachRequest,
  RemoteAgentPtyAttachResponse,
  RemoteAgentPtyCloseRequest,
  RemoteAgentPtyCloseResponse,
  RemoteAgentPtyControlResponse,
  RemoteAgentPtyCreateRequest,
  RemoteAgentPtyCreateResponse,
  RemoteAgentPtyExited,
  RemoteAgentPtyInput,
  RemoteAgentPtyOutput,
  RemoteAgentPtyOutputAck,
  RemoteAgentPtyResizeRequest,
  RemoteAgentPtyResizeResponse,
  RemoteAgentPtySignalRequest,
  RemoteAgentPtySignalResponse,
} from "./remoteAgentProtocol.pty.ts";
export type {
  RemoteAgentWorkspaceChange,
  RemoteAgentWorkspaceChangeKind,
  RemoteAgentWorkspaceWatchEvent,
  RemoteAgentWorkspaceWatchStartRequest,
  RemoteAgentWorkspaceWatchStartResponse,
  RemoteAgentWorkspaceWatchStopRequest,
  RemoteAgentWorkspaceWatchStopResponse,
} from "./remoteAgentProtocol.workspaceWatch.ts";

export type RemoteAgentFrame =
  | RemoteAgentServiceLeaseFrame
  | RemoteAgentResourceCleanupFrame
  | RemoteAgentControlFrame
  | RemoteAgentWorkspaceWatchFrame
  | RemoteAgentPasteStagingFrame
  | RemoteAgentSearchFrame
  | ScopedCreateFrame
  | ScopedListFrame
  | ScopedMetadataFrame
  | ScopedCopyFrame
  | ScopedPublicationFrame
  | ScopedReadFrame
  | RemoteAgentWriteReceiptFrame
  | RemoteAgentWritePatchFrame
  | RemoteAgentTransferFrame
  | RemoteAgentTerminalAgentFrame
  | RemoteAgentEntryMutationFrame
  | { readonly type: "clientHello"; readonly value: RemoteAgentClientHello }
  | { readonly type: "agentHello"; readonly value: RemoteAgentHello }
  | { readonly type: "diagnosticRequest"; readonly value: RemoteAgentDiagnosticRequest }
  | { readonly type: "diagnosticResponse"; readonly value: RemoteAgentDiagnosticResponse }
  | { readonly type: "cancelRequest"; readonly value: RemoteAgentCancelRequest }
  | { readonly type: "cancelResponse"; readonly value: RemoteAgentCancelResponse }
  | { readonly type: "protocolError"; readonly value: RemoteAgentProtocolError }
  | {
      readonly type: "workspaceOpenRequest";
      readonly value: RemoteAgentWorkspaceOpenRequest;
    }
  | {
      readonly type: "workspaceOpenResponse";
      readonly value: RemoteAgentWorkspaceOpenResponse;
    }
  | { readonly type: "readFileRequest"; readonly value: RemoteAgentReadFileRequest }
  | { readonly type: "readFileResponse"; readonly value: RemoteAgentReadFileResponse }
  | {
      readonly type: "listDirectoryRequest";
      readonly value: RemoteAgentListDirectoryRequest;
    }
  | {
      readonly type: "listDirectoryResponse";
      readonly value: RemoteAgentListDirectoryResponse;
    }
  | {
      readonly type: "filenameSearchRequest";
      readonly value: RemoteAgentFilenameSearchRequest;
    }
  | {
      readonly type: "filenameSearchResponse";
      readonly value: RemoteAgentFilenameSearchResponse;
    }
  | {
      readonly type: "contentSearchRequest";
      readonly value: RemoteAgentContentSearchRequest;
    }
  | {
      readonly type: "contentSearchResponse";
      readonly value: RemoteAgentContentSearchResponse;
    }
  | { readonly type: "writeFileRequest"; readonly value: RemoteAgentWriteFileRequest }
  | { readonly type: "writeFileResponse"; readonly value: RemoteAgentWriteFileResponse }
  | { readonly type: "processRequest"; readonly value: RemoteAgentProcessRequest }
  | { readonly type: "processAccepted"; readonly value: RemoteAgentProcessAccepted }
  | { readonly type: "processOutput"; readonly value: RemoteAgentProcessOutput }
  | { readonly type: "processCompleted"; readonly value: RemoteAgentProcessCompleted }
  | { readonly type: "processAttachRequest"; readonly value: RemoteAgentProcessAttachRequest }
  | { readonly type: "processOutputAck"; readonly value: RemoteAgentProcessOutputAck }
  | { readonly type: "processAckResponse"; readonly value: RemoteAgentProcessAckResponse }
  | { readonly type: "processAttachResponse"; readonly value: RemoteAgentProcessAttachResponse }
  | RemoteAgentPtyFrame
  | RemoteAgentPtyLifecycleFrame
  | RemoteAgentTerminalHostFrame;

export class RemoteAgentProtocolDecodeError extends Error {
  readonly _tag = "RemoteAgentProtocolDecodeError";

  constructor(message: string) {
    super(message);
    this.name = "RemoteAgentProtocolDecodeError";
  }
}
