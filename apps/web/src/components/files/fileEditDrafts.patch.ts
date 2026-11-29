/**
 * E4c: a draft as a patch save. The heavy part (encoding the loaded text and the draft, the
 * multi-edit diff, SHA-256 and base64) runs in the patch worker (E4d,
 * `fileEditDrafts.patch.core`), which keeps the base's bytes per draft and base hash, so
 * autosaves of a large file encode the base once and the main thread stays free. Inserted
 * bytes up to 1 MiB travel inline; more are uploaded in parts before the save. A character the
 * encoding can't hold stops the save so the app can offer "Save as UTF-8" instead of losing it.
 * A newer edit cancels a build still running (`cancelled`).
 *
 * @module fileEditDrafts.patch
 */
import type { ProjectFileTextFormat } from "@bigbud/contracts/workspace/project";
import type { ProjectWriteFilePatch } from "@bigbud/contracts/workspace/projectWritePatch.ts";

import { runDraftPatchJob } from "./fileEditDrafts.patch.client";
import { draftSaveLimit, type DraftEntry } from "./fileEditDrafts.state";
import { formatSizeLimit } from "./fileEditEligibility";

export { sha256Hex } from "./fileEditDrafts.patch.core";

const UTF8: ProjectFileTextFormat = { encoding: "utf-8", bom: false, lineEnding: "lf" };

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
  | { readonly kind: "refused"; readonly message: string }
  /** A newer edit superseded this build before anything was sent. */
  | { readonly kind: "cancelled" };

/** Builds the patch for `contents` against the entry's verified base. */
export async function buildDraftPatch(
  entry: DraftEntry,
  contents: string,
  signal?: AbortSignal,
): Promise<DraftPatch> {
  const baseFormat = entry.format ?? UTF8;
  const limitBytes = draftSaveLimit(entry);
  const result = await runDraftPatchJob(
    {
      key: entry.key,
      baseHash: entry.draft.baseHash,
      baseContents: entry.draft.baseContents,
      baseFormat,
      targetFormat: entry.writeFormat ?? baseFormat,
      contents,
      verified: entry.verifiedBase === entry.draft.baseHash,
      limitBytes,
      limitLabel: formatSizeLimit(limitBytes),
    },
    signal,
  );
  if (result.kind === "needBase")
    return { kind: "refused", message: "The save couldn't be prepared. Retry the save." };
  if (result.kind !== "patch") return result;
  entry.verifiedBase = entry.draft.baseHash;
  return { ...result, contents: result.contents ?? contents };
}
