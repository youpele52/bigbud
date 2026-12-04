/**
 * E4c/E4d: the heavy part of a patch save, runnable in a Web Worker or inline. The loaded text
 * is encoded back to the file's own bytes (checked once against the disk hash, so byte offsets
 * are exact; the bytes are kept per draft and base hash), the draft is encoded the same way
 * (line breaks typed into a CRLF or CR file take that ending), and the edits are the changed
 * regions of the two byte strings. Between steps the job yields and stops if it was cancelled
 * (a newer edit superseded it).
 *
 * @module fileEditDrafts.patch.core
 */
import type { ProjectFileTextFormat } from "@bigbud/contracts/workspace/project";
import {
  PROJECT_WRITE_PATCH_INLINE_MAX_BYTES,
  PROJECT_WRITE_PATCH_MAX_INSERTED_BYTES,
  type ProjectWriteFilePatch,
} from "@bigbud/contracts/workspace/projectWritePatch.ts";
import { bytesToBase64 } from "@bigbud/shared/filePatch";
import { diffFileBytes } from "@bigbud/shared/filePatch.diff";
import { encodeText, matchLineEndings } from "@bigbud/shared/textEncoding";

export interface PatchJob {
  /** The draft the base belongs to (its bytes are cached under this key). */
  readonly key: string;
  readonly baseHash: string;
  /** The loaded text; omitted when the runner already holds this base's bytes. */
  readonly baseContents?: string | undefined;
  readonly baseFormat: ProjectFileTextFormat;
  readonly targetFormat: ProjectFileTextFormat;
  readonly contents: string;
  /** The base's re-encoded bytes were already checked against `baseHash`. */
  readonly verified: boolean;
  readonly limitBytes: number;
  readonly limitLabel: string;
}

export type PatchJobResult =
  | {
      readonly kind: "patch";
      /** The text that will be on disk, when line endings changed it (else the draft as is). */
      readonly contents?: string;
      readonly resultSha256: string;
      readonly resultSize: number;
      readonly patch: ProjectWriteFilePatch;
      /** Every edit's inserted bytes; sent by upload when `patch.insertedUpload`. */
      readonly inserted: Uint8Array;
    }
  | { readonly kind: "unrepresentable"; readonly message: string }
  | { readonly kind: "refused"; readonly message: string }
  /** The runner lost the base's bytes: send the job again with `baseContents`. */
  | { readonly kind: "needBase" }
  | { readonly kind: "cancelled" };

export type BaseCache = Map<string, { readonly hash: string; readonly bytes: Uint8Array }>;
/** Bases kept at once: each can be hundreds of megabytes. */
export const BASE_CACHE_ENTRIES = 2;

const LABELS: Record<string, string> = {
  "utf-8": "UTF-8",
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  "utf-32le": "UTF-32 LE",
  "utf-32be": "UTF-32 BE",
  shift_jis: "Shift_JIS",
  "euc-jp": "EUC-JP",
  "windows-1252": "Windows-1252",
};

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function rememberBase(cache: BaseCache, key: string, hash: string, bytes: Uint8Array) {
  cache.delete(key);
  cache.set(key, { hash, bytes });
  while (cache.size > BASE_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
}

/** Builds the patch for `job`, or says why it can't (see `PatchJobResult`). */
export async function runPatchJob(
  job: PatchJob,
  cache: BaseCache,
  cancelled: () => boolean,
): Promise<PatchJobResult> {
  const step = async () => {
    await nextTurn();
    return cancelled();
  };
  let baseBytes = cache.get(job.key)?.hash === job.baseHash ? cache.get(job.key)!.bytes : null;
  if (!baseBytes) {
    if (job.baseContents === undefined) return { kind: "needBase" };
    const encoded = encodeText(job.baseContents, job.baseFormat);
    if (encoded.kind !== "bytes")
      return {
        kind: "refused",
        message: "The loaded text can't be written back exactly. Reload the file.",
      };
    baseBytes = encoded.bytes;
    rememberBase(cache, job.key, job.baseHash, baseBytes);
  }
  // The offsets are only right if the loaded text re-encodes to the very bytes on disk.
  if (!job.verified && (await sha256Hex(baseBytes)) !== job.baseHash)
    return {
      kind: "refused",
      message:
        "The loaded text doesn't match the file's bytes, so it can't be saved. Reload the file.",
    };
  if (await step()) return { kind: "cancelled" };
  const text = matchLineEndings(job.contents, job.baseFormat.lineEnding);
  const result = encodeText(text, job.targetFormat);
  if (result.kind === "invalid")
    return {
      kind: "refused",
      message:
        "The draft holds a broken character (an unpaired surrogate) that no encoding can save. Delete it and the save resumes.",
    };
  if (result.kind === "unrepresentable") {
    const label = LABELS[job.targetFormat.encoding] ?? job.targetFormat.encoding;
    return {
      kind: "unrepresentable",
      message: `This file is ${label}, which can't hold “${result.character}”. Save as UTF-8 to keep it, or remove it to save in ${label}.`,
    };
  }
  if (result.kind !== "bytes")
    return { kind: "refused", message: "This encoding can't be saved here." };
  if (result.bytes.byteLength > job.limitBytes)
    return {
      kind: "refused",
      message: `Draft exceeds the ${job.limitLabel} save limit. Reduce it before retrying.`,
    };
  if (await step()) return { kind: "cancelled" };
  const diff = diffFileBytes(baseBytes, result.bytes);
  if (diff.inserted.byteLength > PROJECT_WRITE_PATCH_MAX_INSERTED_BYTES)
    return {
      kind: "refused",
      message: `This edit inserts more than ${PROJECT_WRITE_PATCH_MAX_INSERTED_BYTES / 1024 / 1024} MiB at once, more than one save can carry. Undo part of it, save, then add the rest.`,
    };
  if (await step()) return { kind: "cancelled" };
  const resultSha256 = await sha256Hex(result.bytes);
  const upload = diff.inserted.byteLength > PROJECT_WRITE_PATCH_INLINE_MAX_BYTES;
  return {
    kind: "patch",
    ...(text === job.contents ? {} : { contents: text }),
    resultSha256,
    resultSize: result.bytes.byteLength,
    inserted: diff.inserted,
    patch: {
      baseSize: diff.baseSize,
      resultSha256,
      resultSize: diff.resultSize,
      edits: diff.edits,
      inserted: upload ? "" : bytesToBase64(diff.inserted),
      ...(upload ? { insertedUpload: true } : {}),
    },
  };
}
