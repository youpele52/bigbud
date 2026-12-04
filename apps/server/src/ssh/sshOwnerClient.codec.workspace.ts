import { posix } from "node:path";

import { decodeMessage, WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { isReadableBytePath } from "../workspace/WorkspaceEntryNameEscape.ts";
import {
  boolValue,
  bytesValue,
  invalid,
  SshOwnerClientOwnerError,
  uintValue,
} from "./sshOwnerClient.codec.wire.ts";
import {
  writeWorkspaceReadSelection,
  type WorkspaceRead,
} from "./sshOwnerClient.codec.workspace.read.ts";

const MAX_PATH_BYTES = 4_096;
const MAX_INDEX_ENTRIES = 25_000;
export const MAX_WORKSPACE_WRITE_BYTES = 48 * 1024;
const MAX_CONTENT_SEARCH_QUERY_BYTES = 4_096;
// Match the public workspace search contract and bound the private owner reply independently.
const MAX_CONTENT_SEARCH_MATCHES = 100;
const workspacePathDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

interface WorkspaceRoot {
  readonly workspaceRoot: string;
}

interface WorkspacePaths extends WorkspaceRoot {
  readonly relativePath: string;
}

/** The `stat` version every full-read part and digest carries (E4b). */
export interface SshOwnerFileVersion {
  readonly sizeBytes: number;
  readonly modifiedUnixSeconds: number;
  readonly changedUnixSeconds: number;
  readonly inode: number;
}

export type SshOwnerClientWorkspaceReadInput = WorkspacePaths &
  WorkspaceRead & {
    readonly executionTargetId: string;
    /** E4d: the raw path of a non-UTF-8 name (read only); `relativePath` is then empty. */
    readonly relativePathBytes?: Uint8Array | undefined;
  };

export type SshOwnerWorkspaceReadOperation = WorkspacePaths & {
  readonly kind: "proofWorkspaceRead";
  readonly read: WorkspaceRead;
  /** E4d: the raw path of a non-UTF-8 name; `relativePath` is then empty. */
  readonly relativePathBytes?: Uint8Array | undefined;
};

export interface SshOwnerClientWorkspaceFile {
  readonly previewSocket?: string;
  readonly data: Uint8Array;
  readonly sizeBytes: number;
  readonly truncated: boolean;
  readonly sha256?: string;
  /** Host `test -w` on the file and its folder, preview only (E4a); absent claims nothing. */
  readonly fileWritable?: boolean;
  readonly folderWritable?: boolean;
  /** Chunk, digest and stat only (E4b, E4d). */
  readonly version?: SshOwnerFileVersion;
}

interface WorkspaceDirectoryPaths extends WorkspaceRoot {
  readonly relativeDir: string;
}

export interface SshOwnerClientWorkspaceListInput extends WorkspaceDirectoryPaths {
  readonly executionTargetId: string;
}

export interface SshOwnerWorkspaceListOperation extends WorkspaceDirectoryPaths {
  readonly kind: "proofWorkspaceList";
}

export interface SshOwnerWorkspaceSnapshotOperation extends WorkspaceDirectoryPaths {
  readonly kind: "proofWorkspaceSnapshot";
}

export interface SshOwnerClientWorkspaceIndexInput extends WorkspaceRoot {
  readonly executionTargetId: string;
}

export interface SshOwnerWorkspaceIndexOperation extends WorkspaceRoot {
  readonly kind: "proofWorkspaceIndex";
}

export interface SshOwnerClientWorkspaceWriteInput extends WorkspacePaths {
  readonly executionTargetId: string;
  readonly contents: Uint8Array;
  readonly transferStage?: boolean;
}

export interface SshOwnerWorkspaceWriteOperation extends WorkspacePaths {
  readonly kind: "proofWorkspaceWrite" | "proofWorkspaceCreate";
  readonly contents: Uint8Array;
  readonly transferStage?: boolean;
}

export interface SshOwnerClientWorkspaceIndex {
  readonly entries: ReadonlyArray<{ readonly path: string; readonly directory: boolean }>;
  readonly truncated: boolean;
}

interface WorkspaceContentSearch extends WorkspaceRoot {
  readonly query: string;
  readonly limit: number;
}

export interface SshOwnerClientWorkspaceContentSearchInput extends WorkspaceContentSearch {
  readonly executionTargetId: string;
}

export interface SshOwnerWorkspaceContentSearchOperation extends WorkspaceContentSearch {
  readonly kind: "proofWorkspaceContentSearch";
}

interface SshOwnerWorkspaceMatch {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
  readonly lineText: string;
}

export interface SshOwnerClientWorkspaceContentMatches {
  readonly matches: ReadonlyArray<SshOwnerWorkspaceMatch>;
  readonly truncated: boolean;
}

interface WorkspaceChild {
  readonly name: string;
  readonly directory: boolean;
  /** `name` is the owner's lossless escape of a non-UTF-8 name; list it read only (E4a). */
  readonly nameNotUtf8?: boolean;
}

export interface SshOwnerClientWorkspaceDirectory {
  readonly entries: readonly WorkspaceChild[];
  readonly truncated: boolean;
}

const validPathOperand = (path: string) =>
  path.length > 0 && !path.includes("\0") && Buffer.byteLength(path) <= MAX_PATH_BYTES;
const normalComponent = (part: string) => part.length > 0 && part !== "." && part !== "..";
const hasDrivePrefix = (path: string) => /^[a-z]:/i.test(path);
// UTF-8 encoding would silently replace an unpaired UTF-16 surrogate.
const hasUnpairedSurrogate = (path: string) => /[\uD800-\uDFFF]/u.test(path);

const normalRelativePath = (path: string) =>
  validPathOperand(path) && !hasUnpairedSurrogate(path) && path.split("/").every(normalComponent);
export const validRelativeOperand = (path: string) =>
  normalRelativePath(path) && !path.startsWith("\\") && !hasDrivePrefix(path);

const editableComponent = (part: string) =>
  Buffer.byteLength(part) <= 255 && !part.includes("\\") && !/^\.bigbud-/i.test(part);

export const isTransferStageComponent = (part: string) => /^\.bigbud-xfer-[0-9a-f]{32}$/.test(part);

export const validTransferStageOperand = (path: string, transferStage = false) => {
  if (!validRelativeOperand(path)) return false;
  const parts = path.split("/");
  const stages = parts.filter(isTransferStageComponent);
  if (!transferStage) return parts.every(editableComponent);
  return (
    stages.length === 1 && parts.every((part) => part === stages[0] || editableComponent(part))
  );
};

export function writeWorkspaceRoot(
  writer: WireWriter,
  { workspaceRoot }: WorkspaceRoot,
  field = 1,
) {
  // Keep the exact root binding; the owner authorizes it.
  if (
    typeof workspaceRoot !== "string" ||
    !validPathOperand(workspaceRoot) ||
    !posix.isAbsolute(workspaceRoot) ||
    hasUnpairedSurrogate(workspaceRoot)
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  writer.fieldString(field, workspaceRoot);
}

export function clampWorkspaceContentSearchLimit(limit: number): number {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new SshOwnerClientOwnerError("invalidOperands");
  return Math.min(limit, MAX_CONTENT_SEARCH_MATCHES);
}

export function writeWorkspaceContentSearch(writer: WireWriter, operation: WorkspaceContentSearch) {
  const { query, limit } = operation;
  if (
    typeof query !== "string" ||
    !query ||
    query.includes("\0") ||
    Buffer.byteLength(query) > MAX_CONTENT_SEARCH_QUERY_BYTES ||
    hasUnpairedSurrogate(query)
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  writeWorkspaceRoot(writer, operation);
  writer.fieldString(2, query);
  writer.fieldUint(3, clampWorkspaceContentSearchLimit(limit));
}

export function writeWorkspaceList(writer: WireWriter, operation: WorkspaceDirectoryPaths) {
  const { relativeDir } = operation;
  // An empty relative directory selects the bound root.
  if (
    typeof relativeDir !== "string" ||
    (relativeDir !== "" && !validRelativeOperand(relativeDir))
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  writeWorkspaceRoot(writer, operation);
  writer.fieldString(2, relativeDir);
}

export function isWorkspaceWriteContents(contents: unknown): contents is Uint8Array {
  return contents instanceof Uint8Array && contents.byteLength <= MAX_WORKSPACE_WRITE_BYTES;
}

export function writeWorkspaceWrite(
  writer: WireWriter,
  operation: SshOwnerWorkspaceWriteOperation,
) {
  const { relativePath, contents } = operation;
  if (
    typeof relativePath !== "string" ||
    !validTransferStageOperand(
      relativePath,
      operation.kind === "proofWorkspaceCreate" && operation.transferStage === true,
    ) ||
    !isWorkspaceWriteContents(contents)
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  writeWorkspaceRoot(writer, operation);
  writer.fieldString(2, relativePath);
  writer.fieldBytes(3, contents);
  if (operation.kind === "proofWorkspaceCreate" && operation.transferStage === true)
    writer.fieldUint(4, 1);
}

export function readWorkspaceSnapshot(bytes: Uint8Array): string {
  let digest: string | undefined;
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1) {
      if (digest !== undefined) return invalid();
      digest = decodeWorkspaceString(bytesValue(wire, reader));
    } else reader.skip(wire);
  });
  if (!digest || /[^0-9a-f]/.test(digest)) return invalid();
  return digest;
}

export function readWorkspaceIndex(bytes: Uint8Array): SshOwnerClientWorkspaceIndex {
  const entries: Array<SshOwnerClientWorkspaceIndex["entries"][number]> = [];
  const paths = new Set<string>();
  let truncated: boolean | undefined;
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1) {
      if (entries.length === MAX_INDEX_ENTRIES) return invalid();
      const { name: path, directory } = readWorkspaceEntry(bytesValue(wire, reader));
      // Index paths are POSIX names; keep literal characters rather than rewriting them.
      if (!normalRelativePath(path) || paths.has(path)) return invalid();
      paths.add(path);
      entries.push({ path, directory });
    } else if (field === 2) {
      if (truncated !== undefined) return invalid();
      truncated = boolValue(wire, reader);
    } else reader.skip(wire);
  });
  return { entries, truncated: truncated ?? false };
}

function decodeWorkspaceString(bytes: Uint8Array): string {
  try {
    return workspacePathDecoder.decode(bytes);
  } catch {
    return invalid();
  }
}

function readWorkspaceMatch(bytes: Uint8Array): SshOwnerWorkspaceMatch {
  let path: string | undefined;
  let line: number | undefined;
  let column: number | undefined;
  let lineText: string | undefined;
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1) {
      if (path !== undefined) return invalid();
      path = decodeWorkspaceString(bytesValue(wire, reader));
    } else if (field === 2) {
      if (line !== undefined) return invalid();
      line = uintValue(wire, reader);
    } else if (field === 3) {
      if (column !== undefined) return invalid();
      column = uintValue(wire, reader);
      if (column === 0 || column > 0xffff_ffff) return invalid();
    } else if (field === 4) {
      if (lineText !== undefined) return invalid();
      lineText = decodeWorkspaceString(bytesValue(wire, reader));
    } else reader.skip(wire);
  });
  if (path === undefined || !validRelativeOperand(path) || line === undefined || line === 0)
    return invalid();
  return { path, line, ...(column === undefined ? {} : { column }), lineText: lineText ?? "" };
}

export function readWorkspaceContentMatches(
  bytes: Uint8Array,
): SshOwnerClientWorkspaceContentMatches {
  const matches: SshOwnerWorkspaceMatch[] = [];
  let truncated: boolean | undefined;
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1) {
      if (matches.length === MAX_CONTENT_SEARCH_MATCHES) return invalid();
      matches.push(readWorkspaceMatch(bytesValue(wire, reader)));
    } else if (field === 2) {
      if (truncated !== undefined) return invalid();
      truncated = boolValue(wire, reader);
    } else reader.skip(wire);
  });
  return { matches, truncated: truncated ?? false };
}

function readWorkspaceEntry(bytes: Uint8Array): WorkspaceChild {
  let name: string | undefined;
  let directory: boolean | undefined;
  let nameNotUtf8: boolean | undefined;
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1) {
      if (name !== undefined) return invalid();
      name = decodeWorkspaceString(bytesValue(wire, reader));
    } else if (field === 2) {
      if (directory !== undefined) return invalid();
      directory = boolValue(wire, reader);
    } else if (field === 3) {
      if (nameNotUtf8 !== undefined) return invalid();
      nameNotUtf8 = boolValue(wire, reader);
    } else reader.skip(wire);
  });
  if (name === undefined) return invalid();
  // Every escape carries a backslash; a flagged name without one is not the owner's escape.
  if (nameNotUtf8 && !name.includes("\\")) return invalid();
  return { name, directory: directory ?? false, ...(nameNotUtf8 ? { nameNotUtf8 } : {}) };
}

export function readWorkspaceDirectory(bytes: Uint8Array): SshOwnerClientWorkspaceDirectory {
  const entries: WorkspaceChild[] = [];
  const names = new Set<string>();
  let truncated: boolean | undefined;
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1) {
      const entry = readWorkspaceEntry(bytesValue(wire, reader));
      const { name } = entry;
      // An escape may spell the same text as a real name with a literal backslash.
      const key = `${entry.nameNotUtf8 ? "x" : "u"}${name}`;
      if (!normalComponent(name) || name.includes("/") || name.includes("\0") || names.has(key))
        return invalid();
      names.add(key);
      entries.push(entry);
    } else if (field === 2) {
      if (truncated !== undefined) return invalid();
      truncated = boolValue(wire, reader);
    } else reader.skip(wire);
  });
  return { entries, truncated: truncated ?? false };
}

export function writeWorkspaceRead(writer: WireWriter, operation: SshOwnerWorkspaceReadOperation) {
  const { workspaceRoot, relativePath, read, relativePathBytes } = operation;
  const byName = relativePathBytes !== undefined && relativePathBytes.byteLength > 0;
  // The owner, not the client, authorizes and resolves the remote relative path.
  if (
    !validPathOperand(workspaceRoot) ||
    !posix.isAbsolute(workspaceRoot) ||
    (byName
      ? relativePath !== "" || !isReadableBytePath(relativePathBytes)
      : !validPathOperand(relativePath))
  ) {
    throw new SshOwnerClientOwnerError("invalidOperands");
  }
  writer.fieldString(1, workspaceRoot);
  if (!byName) writer.fieldString(2, relativePath);
  writeWorkspaceReadSelection(writer, read);
  if (byName) writer.fieldBytes(8, relativePathBytes);
}
