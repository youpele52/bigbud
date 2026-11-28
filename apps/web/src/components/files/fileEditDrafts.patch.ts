/**
 * E4c: a draft as a patch save. The loaded text is encoded back to the file's own bytes
 * (checked once against the disk hash, so byte offsets are exact), the draft is encoded the
 * same way (line breaks typed into a CRLF or CR file take that ending), and the edits are the
 * changed regions of the two byte strings (`diffFileBytes`). Inserted bytes up to 1 MiB travel
 * inline; more are uploaded in parts before the save. The base's bytes are kept per base hash,
 * so autosaves of a large file encode the base once. A character the encoding can't hold stops
 * the save so the app can offer "Save as UTF-8" instead of losing it.
 *
 * @module fileEditDrafts.patch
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

import { draftSaveLimit, type DraftEntry } from "./fileEditDrafts.state";
import { formatSizeLimit } from "./fileEditEligibility";

const UTF8: ProjectFileTextFormat = { encoding: "utf-8", bom: false, lineEnding: "lf" };

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type DraftPatch =
  | {
      readonly kind: "patch";
      /** The text that will be on disk (line endings matched). */
      readonly contents: string;
      readonly resultSha256: string;
      readonly resultSize: number;
      readonly patch: ProjectWriteFilePatch;
      /** Every edit's inserted bytes; sent by upload when `patch.insertedUpload`. */
      readonly inserted: Uint8Array;
    }
  | { readonly kind: "unrepresentable"; readonly message: string }
  | { readonly kind: "refused"; readonly message: string };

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

const baseCache = new WeakMap<DraftEntry, { readonly hash: string; readonly bytes: Uint8Array }>();

/** The base's bytes in its own encoding, encoded once per base hash. */
function encodedBase(entry: DraftEntry, base: ProjectFileTextFormat) {
  const cached = baseCache.get(entry);
  if (cached?.hash === entry.draft.baseHash) return { kind: "bytes" as const, bytes: cached.bytes };
  const encoded = encodeText(entry.draft.baseContents, base);
  if (encoded.kind === "bytes")
    baseCache.set(entry, { hash: entry.draft.baseHash, bytes: encoded.bytes });
  return encoded;
}

/** Builds the patch for `contents` against the entry's verified base. */
export async function buildDraftPatch(entry: DraftEntry, contents: string): Promise<DraftPatch> {
  const base = entry.format ?? UTF8;
  const target = entry.writeFormat ?? base;
  const baseBytes = encodedBase(entry, base);
  if (baseBytes.kind !== "bytes")
    return {
      kind: "refused",
      message: "The loaded text can't be written back exactly. Reload the file.",
    };
  if (entry.verifiedBase !== entry.draft.baseHash) {
    // The offsets are only right if the loaded text re-encodes to the very bytes on disk.
    if ((await sha256Hex(baseBytes.bytes)) !== entry.draft.baseHash)
      return {
        kind: "refused",
        message:
          "The loaded text doesn't match the file's bytes, so it can't be saved. Reload the file.",
      };
    entry.verifiedBase = entry.draft.baseHash;
  }
  const text = matchLineEndings(contents, base.lineEnding);
  const result = encodeText(text, target);
  if (result.kind === "invalid")
    return {
      kind: "refused",
      message:
        "The draft holds a broken character (an unpaired surrogate) that no encoding can save. Delete it and the save resumes.",
    };
  if (result.kind === "unrepresentable") {
    const label = LABELS[target.encoding] ?? target.encoding;
    return {
      kind: "unrepresentable",
      message: `This file is ${label}, which can't hold “${result.character}”. Save as UTF-8 to keep it, or remove it to save in ${label}.`,
    };
  }
  if (result.kind !== "bytes")
    return { kind: "refused", message: "This encoding can't be saved here." };
  const limit = draftSaveLimit(entry);
  if (result.bytes.byteLength > limit)
    return {
      kind: "refused",
      message: `Draft exceeds the ${formatSizeLimit(limit)} save limit. Reduce it before retrying.`,
    };
  const diff = diffFileBytes(baseBytes.bytes, result.bytes);
  if (diff.inserted.byteLength > PROJECT_WRITE_PATCH_MAX_INSERTED_BYTES)
    return {
      kind: "refused",
      message: `This edit inserts more than ${formatSizeLimit(PROJECT_WRITE_PATCH_MAX_INSERTED_BYTES)} at once, more than one save can carry. Undo part of it, save, then add the rest.`,
    };
  const resultSha256 = await sha256Hex(result.bytes);
  const upload = diff.inserted.byteLength > PROJECT_WRITE_PATCH_INLINE_MAX_BYTES;
  return {
    kind: "patch",
    contents: text,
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
