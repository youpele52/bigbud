/**
 * The `WorkspaceRead` selection on the owner wire: a preview, a range, the E4b full-read
 * steps (one 1 MiB part, and a bounded host digest segment), or the E4d version-only stat.
 *
 * @module sshOwnerClient.codec.workspace.read
 */
import { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { EMPTY, SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

const MAX_RANGE_BYTES = 512 * 1024;
/** One E4b full-read part; offsets are multiples of it. */
export const PROOF_FILE_CHUNK_BYTES = 1024 * 1024;
/** The most one digest step hashes on the host (the owner refuses more). */
export const PROOF_FILE_DIGEST_MAX_BYTES = 32 * PROOF_FILE_CHUNK_BYTES;

export type WorkspaceRead =
  | { readonly kind: "streamOpen"; readonly lease: Uint8Array }
  | { readonly kind: "streamClose"; readonly lease: Uint8Array }
  | { readonly kind: "preview" }
  | { readonly kind: "range"; readonly offset: number; readonly maxBytes: number }
  /** E4b full read: one 1 MiB part (offset a multiple of 1 MiB). */
  | { readonly kind: "chunk"; readonly offset: number }
  /**
   * E4b full read, final steps: the host's SHA-256 of `length` bytes from `offset` (both
   * multiples of 1 MiB, at most 32 MiB; clipped at the end of the file).
   */
  | { readonly kind: "digest"; readonly offset: number; readonly length: number }
  /** E4d: the file's version only, for the "changed on disk" hint. */
  | { readonly kind: "stat" };

// Lease control changes owner state even though its authority is read-only.
export function isPreviewLeaseControl(
  operation: import("./sshOwnerClient.codec.ts").SshOwnerClientOperation,
) {
  return (
    operation.kind === "proofWorkspaceRead" &&
    (operation.read.kind === "streamOpen" || operation.read.kind === "streamClose")
  );
}

const alignedOffset = (offset: number) =>
  Number.isSafeInteger(offset) && offset >= 0 && offset % PROOF_FILE_CHUNK_BYTES === 0;

export function writeWorkspaceReadSelection(writer: WireWriter, read: WorkspaceRead) {
  switch (read.kind) {
    case "streamOpen":
    case "streamClose":
      if (read.lease.byteLength !== 32) throw new SshOwnerClientOwnerError("invalidOperands");
      writer.fieldBytes(read.kind === "streamOpen" ? 9 : 10, read.lease);
      break;
    case "preview":
      writer.fieldRepeatedMessage(3, EMPTY);
      break;
    case "range": {
      const { offset, maxBytes } = read;
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(maxBytes) ||
        maxBytes < 0 ||
        maxBytes > MAX_RANGE_BYTES
      ) {
        throw new SshOwnerClientOwnerError("invalidOperands");
      }
      const range = new WireWriter();
      range.fieldUint(1, offset);
      range.fieldUint(2, maxBytes);
      writer.fieldRepeatedMessage(4, range.finish());
      break;
    }
    case "chunk": {
      if (!alignedOffset(read.offset)) throw new SshOwnerClientOwnerError("invalidOperands");
      const chunk = new WireWriter();
      chunk.fieldUint(1, read.offset);
      writer.fieldRepeatedMessage(5, chunk.finish());
      break;
    }
    case "digest": {
      const { offset, length } = read;
      if (
        !alignedOffset(offset) ||
        !alignedOffset(length) ||
        length === 0 ||
        length > PROOF_FILE_DIGEST_MAX_BYTES
      )
        throw new SshOwnerClientOwnerError("invalidOperands");
      const digest = new WireWriter();
      digest.fieldUint(1, offset);
      digest.fieldUint(2, length);
      writer.fieldRepeatedMessage(6, digest.finish());
      break;
    }
    case "stat":
      writer.fieldRepeatedMessage(7, EMPTY);
      break;
    default:
      throw new SshOwnerClientOwnerError("invalidOperands");
  }
}
