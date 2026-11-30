import { isLocalExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";
import type {
  ProjectFileEditCapability,
  ProjectFileTextFormat,
} from "@bigbud/contracts/workspace/project";
import {
  cancelFileEditTimer,
  draftSaveLimit,
  fileEditEncoder,
  fileEditEntries as entries,
  fileEditListeners as listeners,
  updateFileEditDraft as update,
  type DraftSaveCapability,
  type FileEditDraft,
} from "./fileEditDrafts.state";
import { scheduleFileEditSave as schedule } from "./fileEditDrafts.write";
import {
  clearPermanentRefusal,
  observeReadAfterPermanentRefusal,
} from "./fileEditDrafts.refusalReads";
import { forgetStoredRemoteFileEditDrafts } from "./fileEditDrafts.persist";

export { MAX_EDIT_BYTES, getFileEditReadEpoch } from "./fileEditDrafts.state";
export type { FileEditDraft, DraftStatus } from "./fileEditDrafts.state";

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (event) => {
    if ([...entries.values()].some((entry) => entry.draft.status !== "saved")) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
}

export function fileEditKey(cwd: string, relativePath: string, executionTargetId?: string): string {
  return JSON.stringify([executionTargetId ?? null, cwd, relativePath]);
}

export function getFileEditDraft(key: string): FileEditDraft | null {
  return entries.get(key)?.draft ?? null;
}

export function subscribeFileEditDraft(key: string, listener: () => void): () => void {
  const subscribers = listeners.get(key) ?? new Set<() => void>();
  listeners.set(key, subscribers);
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
    if (!subscribers.size) listeners.delete(key);
  };
}

/** Failed or incomplete reads cannot authorize recovery from an older disk snapshot. */
export function invalidateFileEditRead(key: string): void {
  const entry = entries.get(key);
  // A failed "Check disk" read verified nothing: the next automatic read can't offer Retry.
  if (entry) delete entry.checkDiskRequested;
  if (
    !entry ||
    (!entry.draft.diskVerified && !entry.draft.needsVerification && !entry.draft.retryAllowed)
  )
    return;
  update(entry, {
    ...entry.draft,
    diskVerified: false,
    needsVerification: false,
    retryAllowed: entry.failure?.disposition === "not-dispatched",
  });
}

function trimSavedDrafts(): void {
  if (entries.size <= 100) return;
  for (const [key, entry] of entries) {
    if (entries.size <= 100) break;
    if (entry.draft.status === "saved" && !entry.writing && !listeners.has(key))
      entries.delete(key);
  }
}

/** What the backend said it can save for a file (E4c), as the draft keeps it. */
function saveCapability(edit: ProjectFileEditCapability | null | undefined): DraftSaveCapability {
  return edit?.mode === "guarded" && edit.patch === true
    ? { patch: true, maxBytes: edit.maxBytes }
    : { patch: false, maxBytes: edit?.maxBytes ?? 0 };
}

/** Observe only complete, hash-verified reads; oversized files may still resolve retained drafts. */
export function observeFileEditRead(input: {
  cwd: string;
  relativePath: string;
  executionTargetId?: string;
  contents: string;
  sha256: string;
  readEpoch?: number;
  /** E4c: the read's size, encoding and the backend's save capability. */
  sizeBytes?: number;
  textFormat?: ProjectFileTextFormat;
  edit?: ProjectFileEditCapability | null;
}) {
  const key = fileEditKey(input.cwd, input.relativePath, input.executionTargetId);
  const entry = entries.get(key);
  const capability = saveCapability(input.edit);
  const byteSize = () => input.sizeBytes ?? fileEditEncoder.encode(input.contents).byteLength;
  if (!entry) {
    if (byteSize() > draftSaveLimit({ capability })) return;
    entries.set(key, {
      key,
      cwd: input.cwd,
      relativePath: input.relativePath,
      ...(input.executionTargetId ? { executionTargetId: input.executionTargetId } : {}),
      draft: {
        contents: input.contents,
        baseContents: input.contents,
        baseHash: input.sha256,
        status: "saved",
        savedAt: null,
        message: null,
        diskVerified: false,
        retryAllowed: false,
        verificationEpoch: 0,
        needsVerification: false,
        remote: !isLocalExecutionTargetId(input.executionTargetId),
        ...(input.sizeBytes === undefined ? {} : { baseBytes: input.sizeBytes }),
      },
      ...(input.textFormat ? { format: input.textFormat } : {}),
      capability,
      timer: null,
      writing: false,
      readDuringWrite: false,
      revision: 0,
      editingCount: 0,
      disk: { contents: input.contents, hash: input.sha256 },
    });
    for (const listener of listeners.get(key) ?? []) listener();
    trimSavedDrafts();
    return;
  }
  if (entry.writing) {
    entry.readDuringWrite = true;
    return;
  }
  if (input.readEpoch !== undefined && input.readEpoch !== entry.draft.verificationEpoch) {
    if (!entry.draft.needsVerification) update(entry, { ...entry.draft, needsVerification: true });
    return;
  }
  entry.disk = { contents: input.contents, hash: input.sha256 };
  // The latest verified read decides how later saves encode and what they may send.
  entry.capability = capability;
  if (input.textFormat && !entry.writeFormat) entry.format = input.textFormat;
  const verified = {
    ...entry.draft,
    needsVerification: false,
    ...(input.sizeBytes === undefined || entry.draft.baseHash !== input.sha256
      ? {}
      : { baseBytes: input.sizeBytes }),
  };
  // An unknown save is resolved only by what this fresh read shows: the attempted bytes mean it
  // landed (handled below); the original bytes mean a new guarded save is safe, because any late
  // original write checks the same base hash and loses; anything else is a conflict.
  if (entry.failure?.disposition === "unknown" && input.sha256 !== entry.failure.hash) {
    const original = input.sha256 === entry.failure.baseHash;
    update(entry, {
      ...verified,
      status: original ? "error" : "conflict",
      retryAllowed: original,
      diskVerified: !original,
      message: original
        ? "The previous save didn't reach the file. Retry is safe; your draft is retained."
        : "File changed on disk while the save outcome was unknown. Your draft is retained; review before discarding it.",
    });
    return;
  }
  if (
    entry.failure &&
    input.sha256 === entry.failure.hash &&
    input.contents === entry.failure.contents
  ) {
    const attempted = entry.failure;
    delete entry.failure;
    const newer = entry.draft.contents !== attempted.contents;
    update(entry, {
      ...verified,
      baseContents: attempted.contents,
      baseHash: input.sha256,
      status: newer ? "error" : "saved",
      retryAllowed: newer,
      message: newer
        ? "Previous save is on disk. Review and retry to save your newer draft."
        : null,
    });
    return;
  }
  if (entry.draft.contents === input.contents) {
    delete entry.failure;
    update(entry, {
      ...verified,
      baseContents: input.contents,
      baseHash: input.sha256,
      status: "saved",
      savedAt: entry.draft.baseHash === input.sha256 ? entry.draft.savedAt : null,
      retryAllowed: false,
      diskVerified: false,
      message: null,
    });
  } else if (
    entry.draft.baseHash !== input.sha256 &&
    (entry.editingCount > 0 || entry.draft.status !== "saved")
  ) {
    cancelFileEditTimer(entry);
    update(entry, {
      ...verified,
      status: "conflict",
      retryAllowed: false,
      message: "File changed on disk. Your draft is retained; review before discarding it.",
      diskVerified: true,
    });
  } else if (entry.draft.status === "saved") {
    update(entry, {
      ...verified,
      contents: input.contents,
      baseContents: input.contents,
      baseHash: input.sha256,
      savedAt: null,
      message: null,
      diskVerified: false,
    });
  } else if (observeReadAfterPermanentRefusal(entry, verified)) {
    // A permanent refusal keeps its message; only "Check disk" offers Retry again.
  } else if (entry.failure || entry.draft.status === "conflict" || entry.draft.status === "error") {
    update(entry, {
      ...verified,
      status: "error",
      retryAllowed: true,
      diskVerified: true,
      message: "The file still matches the original version. Review and retry to save your draft.",
    });
  } else if (entry.draft.needsVerification) {
    update(entry, verified);
    // Reconnected after a pause and the host still has the base version: resume autosave.
    if (entry.resumeAfterRead && entry.draft.status === "pending") {
      delete entry.resumeAfterRead;
      schedule(entry);
    }
  }
}

export function changeFileEditDraft(key: string, contents: string) {
  const entry = entries.get(key);
  if (!entry) return;
  entry.revision++;
  // A patch still being built for older text is stale: stop it (the save restarts).
  entry.patchAbort?.abort();
  // An encoding refusal wrote nothing: editing the character away saves again.
  const encodingStop = entry.draft.saveAsUtf8 === true && !entry.failure;
  const status =
    !encodingStop &&
    (entry.failure || entry.draft.status === "conflict" || entry.draft.status === "error")
      ? entry.draft.status
      : entry.writing
        ? "saving"
        : contents === entry.draft.baseContents
          ? "saved"
          : "pending";
  update(entry, {
    ...entry.draft,
    contents,
    status,
    savedAt: status === "saved" ? entry.draft.savedAt : null,
  });
  if (status === "pending") schedule(entry);
  else cancelFileEditTimer(entry);
}

/**
 * "Save as UTF-8" (E4c): the draft holds a character the file's encoding can't; save it as
 * UTF-8 (no BOM, same line endings) instead, which changes the file's encoding.
 */
export function saveFileEditDraftAsUtf8(key: string) {
  const entry = entries.get(key);
  if (!entry || entry.writing || entry.draft.saveAsUtf8 !== true) return;
  entry.writeFormat = {
    encoding: "utf-8",
    bom: false,
    lineEnding: entry.format?.lineEnding ?? "lf",
  };
  delete entry.failure;
  update(entry, {
    ...entry.draft,
    status: "pending",
    retryAllowed: false,
    saveAsUtf8: false,
    message: null,
  });
  schedule(entry);
}

/** Only finished attempts may be retired; unknown execution cannot be retried even after edits. */
export function retryFileEditDraft(key: string) {
  const entry = entries.get(key);
  if (
    !entry ||
    entry.writing ||
    entry.draft.status !== "error" ||
    !entry.draft.retryAllowed ||
    // An unknown attempt becomes retryable only after a fresh read showed the original bytes.
    (entry.failure?.disposition === "unknown" && entry.draft.needsVerification)
  )
    return;
  delete entry.failure;
  clearPermanentRefusal(entry);
  update(entry, { ...entry.draft, status: "pending", retryAllowed: false, message: null });
  schedule(entry);
}

export function discardConflictedFileEditDraft(key: string) {
  const entry = entries.get(key);
  if (
    !entry ||
    entry.writing ||
    entry.editingCount > 0 ||
    entry.draft.status !== "conflict" ||
    !entry.draft.diskVerified
  )
    return;
  cancelFileEditTimer(entry);
  delete entry.failure;
  update(entry, {
    ...entry.draft,
    contents: entry.disk.contents,
    baseContents: entry.disk.contents,
    baseHash: entry.disk.hash,
    status: "saved",
    savedAt: null,
    message: null,
    diskVerified: false,
    retryAllowed: false,
    needsVerification: false,
  });
}

/** The verified disk version a conflicted draft is compared against, or null. */
export function getFileEditDiskVersion(key: string): { contents: string; hash: string } | null {
  const entry = entries.get(key);
  return entry?.draft.diskVerified ? { ...entry.disk } : null;
}

/**
 * Keep mine: overwrite only the disk version the user was shown. The save is guarded by that
 * version's hash, so a change made after the conflict appeared conflicts again instead.
 */
export function keepMineFileEditDraft(key: string, shownHash: string) {
  const entry = entries.get(key);
  if (
    !entry ||
    entry.writing ||
    entry.draft.status !== "conflict" ||
    !entry.draft.diskVerified ||
    entry.draft.needsVerification ||
    // A refresh moved the disk version after it was shown; the user must compare again.
    entry.disk.hash !== shownHash
  )
    return;
  delete entry.failure;
  const status = entry.draft.contents === entry.disk.contents ? "saved" : "pending";
  update(entry, {
    ...entry.draft,
    baseContents: entry.disk.contents,
    baseHash: entry.disk.hash,
    status,
    message: null,
    diskVerified: false,
    retryAllowed: false,
  });
  if (status === "pending") schedule(entry);
}

/** A removed workspace takes its drafts with it, in memory and in storage. */
export function forgetFileEditDraftsForWorkspace(cwd: string, executionTargetId?: string) {
  for (const [key, entry] of entries) {
    if (entry.cwd !== cwd || entry.executionTargetId !== executionTargetId) continue;
    cancelFileEditTimer(entry);
    entries.delete(key);
    for (const listener of listeners.get(key) ?? []) listener();
  }
  if (executionTargetId) forgetStoredRemoteFileEditDrafts(cwd, executionTargetId);
}

export function trackFileEditSession(key: string): () => void {
  const entry = entries.get(key);
  if (!entry) return () => {};
  entry.editingCount++;
  return () => {
    entry.editingCount--;
  };
}
