import { createHash, randomBytes } from "node:crypto";
import { posix } from "node:path";

import type { DirectSshUploadCheckpoint } from "../transferJournal.directSshUpload.ts";

const emptySha256 = createHash("sha256").update(new Uint8Array()).digest();
const stageRoot = /^\.bigbud-xfer-[0-9a-f]{32}$/u;
const nestedStageFile = /^\.xfer-part-[0-9a-f]{24}$/u;

export function makeDirectSshUploadId(
  workspaceRoot: string,
  relativePath: string,
  sourceSize: number,
  sourceSha256: string,
): Uint8Array {
  const hash = createHash("sha256");
  for (const part of [workspaceRoot, relativePath, emptySha256.toString("hex"), sourceSha256]) {
    hash.update(part);
    hash.update(Uint8Array.of(0));
  }
  hash.update(encodeU64(0));
  hash.update(encodeU64(sourceSize));
  hash.update(encodeU64(0));
  hash.update(encodeU64(0));
  hash.update(encodeU64(sourceSize));
  return Buffer.concat([randomBytes(8), hash.digest().subarray(0, 8)]);
}

export function isMatchingDirectSshUploadCheckpoint(
  checkpoint: DirectSshUploadCheckpoint,
  input: { readonly relativePath: string },
  sourceSize: number,
  sourceSha256: string,
): boolean {
  const validUploadId = /^[0-9a-f]{32}$/u.test(checkpoint.uploadId);
  if (
    checkpoint.sourceSize !== sourceSize ||
    checkpoint.sourceSha256 !== sourceSha256 ||
    (!validUploadId && !(checkpoint.phase === "claiming" && checkpoint.uploadId === ""))
  )
    return false;
  const parent = posix.dirname(input.relativePath);
  if (posix.dirname(checkpoint.stagePath) !== parent) return false;
  const name = posix.basename(checkpoint.stagePath);
  const nested = input.relativePath.split("/").some((part) => stageRoot.test(part));
  return nested ? nestedStageFile.test(name) : stageRoot.test(name);
}

function encodeU64(value: number): Buffer {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(value));
  return bytes;
}
