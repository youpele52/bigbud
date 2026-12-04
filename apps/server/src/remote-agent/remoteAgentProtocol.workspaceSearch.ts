import type { RemoteAgentDirectoryEntry } from "./remoteAgentProtocol.ts";

/** Filename and content search frames (`workspace.proto`, frames 14-17). */
export interface RemoteAgentFilenameSearchRequest {
  readonly requestId: string;
  readonly operationId: string;
  readonly requestDigest: Uint8Array;
  readonly workspaceHandle: string;
  readonly path: string;
  readonly query: string;
  readonly maxResults: number;
}

export interface RemoteAgentFilenameSearchResponse {
  readonly requestId: string;
  readonly operationId: string;
  readonly terminal: boolean;
  readonly entries: ReadonlyArray<RemoteAgentDirectoryEntry>;
  readonly truncated: boolean;
  readonly errorCode: string;
  readonly errorMessage: string;
}

export interface RemoteAgentContentMatch {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly excerpt: string;
}

export interface RemoteAgentContentSearchRequest {
  readonly requestId: string;
  readonly operationId: string;
  readonly requestDigest: Uint8Array;
  readonly workspaceHandle: string;
  readonly path: string;
  readonly query: string;
  readonly maxResults: number;
}

export interface RemoteAgentContentSearchResponse {
  readonly requestId: string;
  readonly operationId: string;
  readonly terminal: boolean;
  readonly matches: ReadonlyArray<RemoteAgentContentMatch>;
  readonly truncated: boolean;
  readonly errorCode: string;
  readonly errorMessage: string;
}
