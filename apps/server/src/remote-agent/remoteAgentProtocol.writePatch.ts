/**
 * E4c patch-save frames (`workspace.proto`, frames 140-141, capability `workspace.write-patch`
 * 1.0). One save path for every size: ordered edits against the base, the inserted bytes in
 * parts, bounded compose steps beside the target, then the D13 commit.
 */
export const REMOTE_AGENT_WRITE_PATCH_CAPABILITY = "workspace.write-patch";

export const REMOTE_AGENT_PATCH_STEP = {
  begin: 1,
  part: 2,
  compose: 3,
  commit: 4,
  status: 5,
  abort: 6,
} as const;

export const REMOTE_AGENT_PATCH_STATE = {
  uploading: 1,
  composing: 2,
  composed: 3,
  committed: 4,
  aborted: 5,
} as const;

export interface RemoteAgentWritePatchEdit {
  readonly offset: number;
  readonly deleteLength: number;
  readonly insertLength: number;
}

export interface RemoteAgentWritePatchRequest {
  readonly requestId: string;
  readonly operationId: string;
  readonly workspaceHandle: string;
  readonly path: string;
  readonly step: number;
  readonly uploadId: string;
  readonly baseSha256: string;
  readonly baseSize: number;
  readonly resultSha256: string;
  readonly resultSize: number;
  readonly edits: ReadonlyArray<RemoteAgentWritePatchEdit>;
  readonly offset: number;
  readonly data: Uint8Array;
}

export interface RemoteAgentWritePatchResponse {
  readonly requestId: string;
  readonly operationId: string;
  readonly uploadId: string;
  readonly state: number;
  readonly received: number;
  readonly composed: number;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly currentSha256: string;
  readonly resultSha256: string;
  readonly inPlace: boolean;
}

export type RemoteAgentWritePatchFrame =
  | { readonly type: "writePatchRequest"; readonly value: RemoteAgentWritePatchRequest }
  | { readonly type: "writePatchResponse"; readonly value: RemoteAgentWritePatchResponse };
