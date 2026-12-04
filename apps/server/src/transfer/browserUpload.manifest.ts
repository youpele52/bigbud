import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { BrowserUploadBeginInput } from "@bigbud/contracts/transfer/transfer.rpc.ts";
import { TRANSFER_UPLOAD_PART_BYTES } from "@bigbud/contracts/transfer/transfer.limits.ts";
import { browserUploadError } from "./browserUpload.errors.ts";

export interface BrowserUploadBinding {
  readonly chunks: readonly string[];
  readonly keyHash: string;
}

const hex = /^[a-f0-9]{64}$/;
const keyHash = (key: string) => createHash("sha256").update(key).digest("hex");

export function browserUploadIdentity(
  input: BrowserUploadBeginInput,
  destination: BrowserUploadBeginInput["destination"],
  route: string,
) {
  if (!input.resume) return undefined;
  const { chunks, key } = input.resume;
  if (!hex.test(key) || !validChunks(chunks, input.size))
    throw browserUploadError("InvalidMetadata");
  const scope = JSON.stringify([
    "browser-upload-v1",
    route,
    destination.executionTargetId,
    destination.workspaceRoot,
    destination.relativePath,
    input.placement,
    input.filename,
    input.size,
    chunks,
  ]);
  return {
    transferId: createHmac("sha256", Buffer.from(key, "hex"))
      .update(scope)
      .digest("hex")
      .slice(0, 32),
    binding: { chunks, keyHash: keyHash(key) },
  };
}

function validChunks(chunks: unknown, size: number): chunks is readonly string[] {
  return (
    Array.isArray(chunks) &&
    chunks.length === Math.ceil(size / TRANSFER_UPLOAD_PART_BYTES) &&
    chunks.every((digest) => typeof digest === "string" && hex.test(digest))
  );
}

export function isBrowserUploadBinding(
  value: unknown,
  size: number,
): value is BrowserUploadBinding {
  return (
    !!value &&
    typeof value === "object" &&
    "keyHash" in value &&
    typeof value.keyHash === "string" &&
    hex.test(value.keyHash) &&
    "chunks" in value &&
    validChunks(value.chunks, size)
  );
}

export function authorizeBrowserUploadPart(
  binding: BrowserUploadBinding | undefined,
  key?: string,
): void {
  if (
    binding &&
    (!key ||
      !hex.test(key) ||
      !timingSafeEqual(Buffer.from(keyHash(key), "hex"), Buffer.from(binding.keyHash, "hex")))
  )
    throw browserUploadError("InvalidOwnerMarker");
}

export function verifyBrowserUploadChunk(
  binding: BrowserUploadBinding,
  size: number,
  offset: number,
  bytes: Uint8Array,
) {
  if (
    offset % TRANSFER_UPLOAD_PART_BYTES !== 0 ||
    bytes.length !== Math.min(size - offset, TRANSFER_UPLOAD_PART_BYTES) ||
    createHash("sha256").update(bytes).digest("hex") !==
      binding.chunks[offset / TRANSFER_UPLOAD_PART_BYTES]
  )
    throw browserUploadError("HashMismatch");
}
