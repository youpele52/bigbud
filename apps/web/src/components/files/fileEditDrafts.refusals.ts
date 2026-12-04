/**
 * How the drafts treat a host's save refusal (E4c): which refusals no retry can fix until the
 * host itself changes, the copy that says what to change, and when a refused Direct SSH patch
 * save may fall back once to the whole-file guarded save.
 *
 * A Direct SSH patch save is refused with `hostToolUnavailable` when the host can't inspect the
 * file's ACLs and extended attributes (no `getfattr` and no `python3`, D16a) or lacks another
 * tool the patch recipe needs. The whole-file guarded save is a separate recipe with its own
 * checks (Python's `os.listxattr`), so one attempt with it is safe: it refuses on its own if it
 * can't check either, and nothing is written by a refusal.
 *
 * @module fileEditDrafts.refusals
 */
import type { ProjectFileTextFormat } from "@bigbud/contracts/workspace/project";

import { fileEditEncoder, MAX_EDIT_BYTES, type DraftEntry } from "./fileEditDrafts.state";
import { isDirectSshTargetId } from "./fileEditEligibility";

/** Refusals that stay until the host or the file changes: "Retry save" is not offered. */
const PERMANENT_REFUSALS: ReadonlySet<string> = new Set([
  "hostToolUnavailable",
  "extendedAttributes",
  "hardLinked",
  "foreignOwner",
  "notRegular",
  "fileNotWritable",
  "folderNotWritable",
  "tooLarge",
]);

export function isPermanentRefusal(refusal: string | undefined): boolean {
  return refusal !== undefined && PERMANENT_REFUSALS.has(refusal);
}

/**
 * The draft's message for a refusal. `this SSH host` is replaced by the workspace's name when
 * the message is shown (`presentFilesErrorMessage`). A permanent refusal says how to recover:
 * fix the host, then "Check disk" (which re-reads the file and offers the retry again).
 */
export function refusalMessage(detail: string, refusal: string, sshTarget: boolean): string {
  const retained = "Nothing was written; your draft is retained.";
  if (refusal === "hostToolUnavailable" && sshTarget)
    return `This SSH host is missing a tool needed to save this file safely. Install python3 (or the acl and attr packages) on this SSH host, then use Check disk to retry. ${retained}`;
  if (isPermanentRefusal(refusal))
    return `${detail} ${retained} Fix this on the host, then use Check disk to retry.`;
  return `${detail} ${retained}`;
}

function refusalOf(cause: unknown): string | undefined {
  if (typeof cause !== "object" || cause === null || !("refusal" in cause)) return undefined;
  return typeof cause.refusal === "string" ? cause.refusal : undefined;
}

function terminal(cause: unknown): boolean {
  return (
    typeof cause === "object" &&
    cause !== null &&
    "writeDisposition" in cause &&
    cause.writeDisposition === "terminal"
  );
}

const UTF8: ProjectFileTextFormat = { encoding: "utf-8", bom: false, lineEnding: "lf" };

/**
 * Whether a refused patch save of `written` may be sent once more as a whole-file guarded save:
 * a Direct SSH host refused it for a missing tool (so nothing was written), and the bytes the
 * guarded save would write (UTF-8, no byte order mark, at most 512 KiB) are exactly the
 * patch's result.
 */
export function wholeSaveFallbackAllowed(
  entry: DraftEntry,
  cause: unknown,
  written: string,
): boolean {
  if (refusalOf(cause) !== "hostToolUnavailable" || !terminal(cause)) return false;
  if (!isDirectSshTargetId(entry.executionTargetId)) return false;
  const format = entry.writeFormat ?? entry.format ?? UTF8;
  if (format.encoding.toLowerCase() !== "utf-8" || format.bom) return false;
  if (written.includes("\0") || /[\uD800-\uDFFF]/u.test(written)) return false;
  return fileEditEncoder.encode(written).byteLength <= MAX_EDIT_BYTES;
}

/** A fallback failure that wrote nothing: the original refusal is what the user should see. */
export function fallbackWroteNothing(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null) return false;
  if ("conflict" in cause && cause.conflict === true) return false;
  if (!("writeDisposition" in cause)) return false;
  return cause.writeDisposition === "terminal" || cause.writeDisposition === "not-dispatched";
}
