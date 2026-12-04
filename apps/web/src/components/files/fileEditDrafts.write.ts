import type { ProjectWriteFileInput } from "@bigbud/contracts/workspace/project";

import { readSshErrorDetails } from "../../lib/ssh.errorInfo";
import { readNativeApi } from "../../rpc/nativeApi";
import { pauseSaveWhileDisconnected } from "./fileEditDrafts.connection";
import { notifyDirectSshSaveRefused } from "./fileEditDrafts.notifications";
import { buildDraftPatch } from "./fileEditDrafts.patch";
import {
  fallbackWroteNothing,
  isPermanentRefusal,
  refusalMessage,
  wholeSaveFallbackAllowed,
} from "./fileEditDrafts.refusals";
import { clearPermanentRefusal } from "./fileEditDrafts.refusalReads";
import {
  clearFileEditSaveProgress,
  PROGRESS_MIN_BYTES,
  watchFileEditSaveProgress,
} from "./fileEditDrafts.progress";
import {
  cancelFileEditTimer,
  fileEditEncoder,
  MAX_EDIT_BYTES,
  saveDelayFor,
  updateFileEditDraft as update,
  type DraftEntry,
  type WriteDisposition,
} from "./fileEditDrafts.state";
import { abortPatchUpload, uploadPatchInserted } from "./fileEditDrafts.upload";
import { isDirectSshTargetId } from "./fileEditEligibility";
import { presentFilesErrorMessage } from "./FilesPanel.errors";

export function scheduleFileEditSave(entry: DraftEntry): void {
  cancelFileEditTimer(entry);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    void save(entry);
  }, saveDelayFor(entry.draft.contents.length));
}

function writeDisposition(cause: unknown): WriteDisposition {
  if (typeof cause !== "object" || cause === null || !("writeDisposition" in cause))
    return "unknown";
  return cause.writeDisposition === "terminal" || cause.writeDisposition === "not-dispatched"
    ? cause.writeDisposition
    : "unknown";
}

async function sha256(contents: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", fileEditEncoder.encode(contents));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A host refusal (E4c): nothing was written, so a retry is safe once the cause is gone. */
function refusalOf(cause: unknown): string | undefined {
  if (typeof cause !== "object" || cause === null || !("refusal" in cause)) return undefined;
  return typeof cause.refusal === "string" ? cause.refusal : undefined;
}

async function save(entry: DraftEntry): Promise<void> {
  if (entry.writing || entry.failure || entry.draft.status !== "pending") return;
  if (pauseSaveWhileDisconnected(entry)) return;
  const { contents, baseHash } = entry.draft;
  let operationId = `file-edit-${crypto.randomUUID()}`;
  const revision = entry.revision;
  // E4c: a backend with patch saves takes any size up to its cap, in the file's encoding.
  const patching = entry.capability?.patch === true;
  if (!patching && fileEditEncoder.encode(contents).byteLength > MAX_EDIT_BYTES) {
    update(entry, {
      ...entry.draft,
      status: "error",
      retryAllowed: true,
      message: "Draft exceeds the 512 KiB edit limit. Reduce it before retrying.",
    });
    return;
  }
  entry.writing = true;
  entry.readDuringWrite = false;
  update(entry, {
    ...entry.draft,
    status: "saving",
    message: null,
    retryAllowed: false,
    diskVerified: false,
    needsVerification: false,
    verificationEpoch: entry.draft.verificationEpoch + 1,
  });
  let dispatched = false;
  let nextHash = baseHash;
  let written = contents;
  let writtenBytes: number | undefined;
  let stopProgress: (() => void) | undefined;
  /** Inserted bytes sent ahead of the save; dropped on the server if the save fails. */
  let uploaded: number | undefined;
  try {
    const api = readNativeApi();
    if (!api) throw new Error("Connection unavailable.");
    const target = {
      cwd: entry.cwd,
      relativePath: entry.relativePath,
      ...(entry.executionTargetId ? { executionTargetId: entry.executionTargetId } : {}),
      expectedSha256: baseHash,
      operationId,
    };
    let request: ProjectWriteFileInput;
    if (patching) {
      // E4d: a newer edit cancels this build; the save then starts over with it.
      const abort = new AbortController();
      entry.patchAbort = abort;
      const built = await buildDraftPatch(entry, contents, abort.signal);
      if (entry.patchAbort === abort) delete entry.patchAbort;
      if (built.kind === "cancelled") {
        entry.writing = false;
        update(entry, { ...entry.draft, status: "pending" });
        return;
      }
      if (built.kind !== "patch") {
        entry.writing = false;
        update(entry, {
          ...entry.draft,
          status: "error",
          retryAllowed: true,
          saveAsUtf8: built.kind === "unrepresentable",
          message: built.message,
        });
        return;
      }
      nextHash = built.resultSha256;
      written = built.contents;
      writtenBytes = built.resultSize;
      request = { ...target, contents: "", patch: built.patch };
      const large =
        built.inserted.byteLength >= PROGRESS_MIN_BYTES || built.resultSize >= PROGRESS_MIN_BYTES;
      // Large inserts go to the server in parts first; nothing reaches the host until the save.
      if (built.patch.insertedUpload) {
        uploaded = built.inserted.byteLength;
        await uploadPatchInserted(
          api,
          operationId,
          built.inserted,
          (doneBytes, totalBytes) => {
            if (large)
              update(entry, {
                ...entry.draft,
                progress: { phase: "sending", doneBytes, totalBytes },
              });
          },
          undefined,
          entry.executionTargetId,
        );
      }
      if (large) stopProgress = watchFileEditSaveProgress(entry, operationId);
    } else {
      nextHash = await sha256(contents);
      request = { ...target, contents };
    }
    dispatched = true;
    let result: Awaited<ReturnType<typeof api.projects.writeFile>>;
    try {
      result = await api.projects.writeFile(request);
    } catch (cause) {
      if (!patching || !wholeSaveFallbackAllowed(entry, cause, written)) throw cause;
      // The host can't run the patch recipe's checks; nothing was written. Its whole-file
      // guarded save checks on its own (refusing too if it can't), so try it once.
      if (uploaded !== undefined) abortPatchUpload(api, operationId, uploaded);
      uploaded = undefined;
      operationId = `file-edit-${crypto.randomUUID()}`;
      nextHash = await sha256(written);
      try {
        result = await api.projects.writeFile({ ...target, operationId, contents: written });
      } catch (fallback) {
        throw fallbackWroteNothing(fallback) ? cause : fallback;
      }
    }
    const newer = entry.revision !== revision;
    // A backend that reports different bytes than were sent must be re-read before trusting it.
    const reported = result?.resultSha256;
    const mismatch = reported !== undefined && reported !== nextHash;
    entry.writing = false;
    if (mismatch) {
      // Never show "saved" for bytes the host did not confirm; a fresh read settles it.
      entry.failure = {
        contents: written,
        baseHash,
        hash: nextHash,
        operationId,
        disposition: "terminal",
      };
      update(entry, {
        ...entry.draft,
        status: "error",
        retryAllowed: false,
        diskVerified: false,
        needsVerification: true,
        verificationEpoch: entry.draft.verificationEpoch + 1,
        message: "The host reported different bytes than were sent. Checking the file on disk.",
      });
      return;
    }
    // "Save as UTF-8" changed the file's encoding for every later save.
    if (entry.writeFormat) {
      entry.format = entry.writeFormat;
      delete entry.writeFormat;
    }
    entry.verifiedBase = nextHash;
    update(entry, {
      ...entry.draft,
      ...(newer ? {} : { contents: written }),
      baseContents: written,
      baseHash: nextHash,
      ...(writtenBytes === undefined ? {} : { baseBytes: writtenBytes }),
      saveAsUtf8: false,
      status: newer ? "pending" : "saved",
      savedAt: newer ? null : Date.now(),
      message: null,
      needsVerification: entry.readDuringWrite,
      verificationEpoch: entry.draft.verificationEpoch + 1,
    });
  } catch (cause) {
    // Second review, finding 1: never leave uploaded bytes held on the server.
    const api = readNativeApi();
    if (uploaded !== undefined && api) abortPatchUpload(api, operationId, uploaded);
    const disposition = dispatched ? writeDisposition(cause) : "not-dispatched";
    const refusal = refusalOf(cause);
    entry.failure = { contents: written, baseHash, hash: nextHash, operationId, disposition };
    const raw = cause instanceof Error ? cause.message : String(cause);
    const conflict =
      (typeof cause === "object" &&
        cause !== null &&
        "conflict" in cause &&
        cause.conflict === true) ||
      /workspace file changed since it was read/i.test(raw);
    const detail = presentFilesErrorMessage(raw, entry.executionTargetId);
    // A conflict is about the file, not the host: its message carries no SSH specifics.
    const sshDetails = conflict ? null : readSshErrorDetails(cause);
    entry.writing = false;
    if (refusal !== undefined && isPermanentRefusal(refusal)) entry.permanentRefusal = true;
    else clearPermanentRefusal(entry);
    update(entry, {
      ...entry.draft,
      status: disposition === "unknown" ? "error" : conflict ? "conflict" : "error",
      sshDetails,
      retryAllowed:
        disposition === "not-dispatched" || (refusal !== undefined && !isPermanentRefusal(refusal)),
      diskVerified: false,
      // A refusal wrote nothing: the draft's own message stands until the user retries.
      needsVerification: refusal === undefined,
      verificationEpoch: entry.draft.verificationEpoch + 1,
      message:
        disposition === "unknown"
          ? `${detail}. Save outcome unknown; draft retained. Further saves are blocked because the original write may still finish.`
          : refusal
            ? presentFilesErrorMessage(
                refusalMessage(detail, refusal, isDirectSshTargetId(entry.executionTargetId)),
                entry.executionTargetId,
              )
            : conflict
              ? "File changed on disk. Draft retained; refresh to inspect the latest version before resolving."
              : disposition === "not-dispatched" && entry.draft.remote
                ? "Saves paused: the host isn't reachable. Your draft is retained; retry once connected."
                : `${detail}. Draft retained; verify the file before retrying.`,
    });
    if (
      disposition === "terminal" &&
      (refusal === "extendedAttributes" || refusal === "hostToolUnavailable") &&
      isDirectSshTargetId(entry.executionTargetId)
    ) {
      notifyDirectSshSaveRefused();
    }
  } finally {
    stopProgress?.();
    clearFileEditSaveProgress(entry);
    entry.writing = false;
    if (entry.draft.status === "pending") scheduleFileEditSave(entry);
  }
}
