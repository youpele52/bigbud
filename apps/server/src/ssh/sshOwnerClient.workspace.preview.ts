/**
 * Direct SSH Files preview through the owner (E4b). A UTF-8 file within the owner's 5 MiB
 * preview keeps its single fast request. A larger file, or one the preview refuses as not
 * UTF-8, is read whole in 1 MiB parts, then hashed on the host in 32 MiB segments (each a
 * short owner step, so the read can stop between them), up to
 * `DIRECT_SSH_FULL_READ_MAX_BYTES`, then sniffed and decoded here. Only the owner's
 * "changed" refusal restarts a read; a timeout or I/O failure is reported as itself. An owner
 * without the full-read steps keeps its old answer (the preview's own refusal).
 *
 * @module sshOwnerClient.workspace.preview
 */
import {
  DIRECT_SSH_FULL_READ_MAX_BYTES,
  FullReadChangedSignal,
  type FullReadPort,
} from "../workspace/WorkspaceFileFullRead.ts";
import {
  previewFromFullRead,
  readFullPreview,
  type FullReadPreview,
} from "../workspace/WorkspaceFilePreview.fullRead.ts";
import { hostWriteAccessReadOnly } from "../workspace-runtime/fileEditCapability.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.client.ts";
import type { SshOwnerClientWorkspaceClient } from "./sshOwnerClient.client.workspace.ts";
import type { SshOwnerClientWorkspaceFile } from "./sshOwnerClient.codec.workspace.ts";
import { PROOF_FILE_CHUNK_BYTES } from "./sshOwnerClient.codec.workspace.read.ts";

interface OwnerPreviewInput {
  readonly executionTargetId: string;
  readonly cwd: string;
  readonly relativePath: string;
  /** E4d: the raw path of a non-UTF-8 name. */
  readonly relativePathBytes?: Uint8Array | undefined;
  /** E4d: a large text may go to the app in parts. */
  readonly delivery?: "parts" | undefined;
  /** E4d "Reopen with encoding…". */
  readonly encoding?: string | undefined;
}

export const versionKey = (file: SshOwnerClientWorkspaceFile) => {
  const version = file.version;
  if (!version) throw new SshOwnerClientOwnerError("invalidOperands");
  const { sizeBytes, modifiedUnixSeconds, changedUnixSeconds, inode } = version;
  return `${sizeBytes}:${modifiedUnixSeconds}:${changedUnixSeconds}:${inode}`;
};

export const HASH_TOOL_UNAVAILABLE =
  "This SSH host has no SHA-256 tool (sha256sum, shasum or openssl), so a file this large can't be checked and opened whole.";

export const READ_TIMED_OUT =
  "Reading this file from the SSH host took too long, so it was stopped. Try again.";

const ownerCode = (error: unknown) =>
  error instanceof SshOwnerClientOwnerError ? error.code : undefined;

/**
 * What a refused part or digest step means: the file vanished or changed after part 0
 * (restart), or a failure named for the user (no hash tool, a step that timed out).
 */
function stepFailure(error: unknown): unknown {
  const code = ownerCode(error);
  if (code === "workspaceFileChanged") return new FullReadChangedSignal(error);
  if (code === "workspaceHashToolUnavailable")
    return new Error(HASH_TOOL_UNAVAILABLE, { cause: error });
  if (code === "workspaceReadTimedOut") return new Error(READ_TIMED_OUT, { cause: error });
  return error;
}

function ownerPort(owner: SshOwnerClientWorkspaceClient, input: OwnerPreviewInput): FullReadPort {
  const paths = ownerPaths(input);
  return {
    partBytes: PROOF_FILE_CHUNK_BYTES,
    readPart: async ({ offset }, signal) => {
      try {
        const file = await owner.readSshOwnerWorkspaceFile(
          { ...paths, kind: "chunk", offset },
          signal,
        );
        return {
          bytes: file.data,
          sizeBytes: file.sizeBytes,
          version: versionKey(file),
          access: { fileWritable: file.fileWritable, folderWritable: file.folderWritable },
        };
      } catch (error) {
        throw stepFailure(error);
      }
    },
    digest: async ({ offset, length }, signal) => {
      const file = await owner
        .readSshOwnerWorkspaceFile({ ...paths, kind: "digest", offset, length }, signal)
        .catch((error: unknown) => {
          throw stepFailure(error);
        });
      if (!file.sha256) throw new SshOwnerClientOwnerError("invalidOperands");
      return { sha256: file.sha256, sizeBytes: file.sizeBytes, version: versionKey(file) };
    },
  };
}

/** Host-side read-only verdict (E4a); `guardedPreview` adds the save capability later. */
const fromHost = (access: Parameters<typeof hostWriteAccessReadOnly>[0]) => () =>
  hostWriteAccessReadOnly(access);

/** The owner's path operands: text, or (E4d) the raw bytes of a non-UTF-8 name. */
export const ownerPaths = (input: Omit<OwnerPreviewInput, "delivery" | "encoding">) => ({
  executionTargetId: input.executionTargetId,
  workspaceRoot: input.cwd,
  relativePath: input.relativePath,
  ...(input.relativePathBytes ? { relativePathBytes: input.relativePathBytes } : {}),
});

const previewOptions = (input: OwnerPreviewInput) => ({
  parts: input.delivery === "parts",
  encoding: input.encoding,
});

export async function readOwnerFilePreview(
  owner: SshOwnerClientWorkspaceClient,
  input: OwnerPreviewInput,
  signal?: AbortSignal,
): Promise<FullReadPreview> {
  let refusal: unknown;
  try {
    const file = await owner.readSshOwnerWorkspaceFile(
      { ...ownerPaths(input), kind: "preview" },
      signal,
    );
    // The owner's preview is already strict UTF-8 without NULs, hashed whole.
    const preview = await previewFromFullRead(
      { kind: "complete", bytes: file.data, sha256: file.sha256 ?? "", access: file },
      fromHost(file),
      signal,
      previewOptions(input),
    );
    if (file.sha256 !== undefined) return preview;
    // No hash (an older owner): never presented as a saveable version.
    const { sha256: _unhashed, ...unhashed } = preview;
    return unhashed;
  } catch (error) {
    const code = ownerCode(error);
    if (code !== "workspaceFileTooLarge" && code !== "workspaceReadFailed") throw error;
    refusal = error;
  }
  signal?.throwIfAborted();
  try {
    return await readFullPreview(
      ownerPort(owner, input),
      { maxBytes: DIRECT_SSH_FULL_READ_MAX_BYTES, signal, ...previewOptions(input) },
      (outcome) => fromHost(outcome.access),
    );
  } catch (error) {
    // An owner without the full-read steps refuses them; keep its preview's own answer.
    if (ownerCode(error) === "invalidOperands") throw refusal;
    throw error;
  }
}
