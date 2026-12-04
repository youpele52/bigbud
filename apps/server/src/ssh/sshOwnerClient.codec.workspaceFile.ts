import { decodeMessage } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { boolValue, bytesValue, EMPTY, invalid, uintValue } from "./sshOwnerClient.codec.wire.ts";
import { PROOF_FILE_CHUNK_BYTES } from "./sshOwnerClient.codec.workspace.read.ts";
import {
  type SshOwnerClientWorkspaceFile,
  type SshOwnerFileVersion,
  type SshOwnerWorkspaceReadOperation,
} from "./sshOwnerClient.codec.workspace.ts";

const MAX_PREVIEW_BYTES = 5 * 1024 * 1024;

function readFileVersion(bytes: Uint8Array): SshOwnerFileVersion {
  const fields: Array<number | undefined> = [];
  decodeMessage(bytes, (field, wire, reader) => {
    if (field < 1 || field > 4) return reader.skip(wire);
    if (fields[field - 1] !== undefined) return invalid();
    fields[field - 1] = uintValue(wire, reader);
  });
  const [sizeBytes = 0, modifiedUnixSeconds = 0, changedUnixSeconds = 0, inode = 0] = fields;
  return { sizeBytes, modifiedUnixSeconds, changedUnixSeconds, inode };
}

export function readWorkspaceFile(bytes: Uint8Array): SshOwnerClientWorkspaceFile {
  let data: Uint8Array | undefined;
  let sizeBytes: number | undefined;
  let truncated: boolean | undefined;
  let sha256: string | undefined;
  let fileWritable: boolean | undefined;
  let folderWritable: boolean | undefined;
  let version: SshOwnerFileVersion | undefined;
  let previewSocket: string | undefined;
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1) {
      if (data !== undefined) return invalid();
      const payload = bytesValue(wire, reader);
      if (payload.byteLength > MAX_PREVIEW_BYTES) return invalid();
      // Expose a plain Uint8Array without copying the captured file.
      data = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
    } else if (field === 2) {
      if (sizeBytes !== undefined) return invalid();
      sizeBytes = uintValue(wire, reader);
    } else if (field === 3) {
      if (truncated !== undefined) return invalid();
      truncated = boolValue(wire, reader);
    } else if (field === 4) {
      const digest = bytesValue(wire, reader);
      if (sha256 !== undefined || digest.byteLength !== 32) return invalid();
      sha256 = Buffer.from(digest).toString("hex");
    } else if (field === 5) {
      if (fileWritable !== undefined) return invalid();
      fileWritable = boolValue(wire, reader);
    } else if (field === 6) {
      if (folderWritable !== undefined) return invalid();
      folderWritable = boolValue(wire, reader);
    } else if (field === 7) {
      if (version !== undefined) return invalid();
      version = readFileVersion(bytesValue(wire, reader));
    } else if (field === 8) {
      if (previewSocket !== undefined) return invalid();
      previewSocket = new TextDecoder("utf-8", { fatal: true }).decode(bytesValue(wire, reader));
      if (!/^\/tmp\/bigbud-oc1-[A-Za-z0-9]{16}\/s$/.test(previewSocket)) return invalid();
    } else reader.skip(wire);
  });
  const result = {
    data: data ?? EMPTY,
    sizeBytes: sizeBytes ?? 0,
    truncated: truncated ?? false,
    ...(sha256 === undefined ? {} : { sha256 }),
    ...(fileWritable === undefined ? {} : { fileWritable }),
    ...(folderWritable === undefined ? {} : { folderWritable }),
    ...(version === undefined ? {} : { version }),
    ...(previewSocket === undefined ? {} : { previewSocket }),
  };
  if (result.data.length > result.sizeBytes) return invalid();
  return result;
}

export function verifyWorkspaceFile(
  read: SshOwnerWorkspaceReadOperation["read"],
  file: SshOwnerClientWorkspaceFile,
): void {
  const { data, sizeBytes, truncated } = file;
  if (read.kind === "streamOpen" || read.kind === "streamClose") {
    if (
      (read.kind === "streamOpen") !== (file.previewSocket !== undefined) ||
      data.length ||
      sizeBytes ||
      truncated ||
      file.version ||
      file.sha256 ||
      file.fileWritable !== undefined ||
      file.folderWritable !== undefined
    )
      return invalid();
    return;
  }
  if (file.previewSocket !== undefined) return invalid();
  if (read.kind === "preview") {
    if (truncated || sizeBytes > MAX_PREVIEW_BYTES || data.length !== sizeBytes) return invalid();
  } else if (read.kind === "chunk") {
    // One part: at most its reported length (shorter when the file changed under the read,
    // which the full-read loop restarts on), the version, the write verdict on part 0 only,
    // no hash.
    const remaining = Math.max(0, sizeBytes - read.offset);
    const expectedLength = Math.min(remaining, PROOF_FILE_CHUNK_BYTES);
    const first = read.offset === 0;
    if (
      file.version?.sizeBytes !== sizeBytes ||
      file.sha256 !== undefined ||
      (file.fileWritable === undefined) === first ||
      (file.folderWritable === undefined) === first ||
      data.length > expectedLength ||
      truncated !== data.length < remaining
    )
      return invalid();
  } else if (read.kind === "stat") {
    // E4d: the version alone.
    if (
      file.version?.sizeBytes !== sizeBytes ||
      file.sha256 !== undefined ||
      data.length !== 0 ||
      truncated ||
      file.fileWritable !== undefined ||
      file.folderWritable !== undefined
    )
      return invalid();
  } else if (read.kind === "digest") {
    if (
      file.version?.sizeBytes !== sizeBytes ||
      file.sha256 === undefined ||
      data.length !== 0 ||
      truncated ||
      file.fileWritable !== undefined ||
      file.folderWritable !== undefined
    )
      return invalid();
  } else {
    const remaining = Math.max(0, sizeBytes - read.offset);
    const expectedLength = Math.min(remaining, read.maxBytes);
    const expectedTruncated = expectedLength < remaining;
    if (
      file.sha256 !== undefined ||
      file.fileWritable !== undefined ||
      file.folderWritable !== undefined ||
      file.version !== undefined ||
      data.length !== expectedLength ||
      truncated !== expectedTruncated
    )
      return invalid();
  }
}
