import { readSshErrorDetails } from "../../lib/ssh.errorInfo";
import { readNativeApi } from "../../rpc/nativeApi";
import { pauseSaveWhileDisconnected } from "./fileEditDrafts.connection";
import {
  cancelFileEditTimer,
  fileEditEncoder,
  MAX_EDIT_BYTES,
  SAVE_DELAY_MS,
  updateFileEditDraft as update,
  type DraftEntry,
  type WriteDisposition,
} from "./fileEditDrafts.state";
import { presentFilesErrorMessage } from "./FilesPanel.errors";

export function scheduleFileEditSave(entry: DraftEntry): void {
  cancelFileEditTimer(entry);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    void save(entry);
  }, SAVE_DELAY_MS);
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

async function save(entry: DraftEntry): Promise<void> {
  if (entry.writing || entry.failure || entry.draft.status !== "pending") return;
  if (pauseSaveWhileDisconnected(entry)) return;
  const { contents, baseHash } = entry.draft;
  const operationId = `file-edit-${crypto.randomUUID()}`;
  const revision = entry.revision;
  if (fileEditEncoder.encode(contents).byteLength > MAX_EDIT_BYTES) {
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
  try {
    const api = readNativeApi();
    if (!api) throw new Error("Connection unavailable.");
    nextHash = await sha256(contents);
    dispatched = true;
    const result = await api.projects.writeFile({
      cwd: entry.cwd,
      relativePath: entry.relativePath,
      ...(entry.executionTargetId ? { executionTargetId: entry.executionTargetId } : {}),
      contents,
      expectedSha256: baseHash,
      operationId,
    });
    const newer = entry.revision !== revision;
    // A backend that reports different bytes than were sent must be re-read before trusting it.
    const reported = result?.resultSha256;
    const mismatch = reported !== undefined && reported !== nextHash;
    entry.writing = false;
    if (mismatch) {
      // Never show "saved" for bytes the host did not confirm; a fresh read settles it.
      entry.failure = { contents, baseHash, hash: nextHash, operationId, disposition: "terminal" };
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
    update(entry, {
      ...entry.draft,
      baseContents: contents,
      baseHash: nextHash,
      status: newer ? "pending" : "saved",
      savedAt: newer ? null : Date.now(),
      message: null,
      needsVerification: entry.readDuringWrite,
      verificationEpoch: entry.draft.verificationEpoch + 1,
    });
  } catch (cause) {
    const disposition = dispatched ? writeDisposition(cause) : "not-dispatched";
    entry.failure = { contents, baseHash, hash: nextHash, operationId, disposition };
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
    update(entry, {
      ...entry.draft,
      status: disposition === "unknown" ? "error" : conflict ? "conflict" : "error",
      sshDetails,
      retryAllowed: disposition === "not-dispatched",
      diskVerified: false,
      needsVerification: true,
      verificationEpoch: entry.draft.verificationEpoch + 1,
      message:
        disposition === "unknown"
          ? `${detail}. Save outcome unknown; draft retained. Further saves are blocked because the original write may still finish.`
          : conflict
            ? "File changed on disk. Draft retained; refresh to inspect the latest version before resolving."
            : disposition === "not-dispatched" && entry.draft.remote
              ? "Saves paused: the host isn't reachable. Your draft is retained; retry once connected."
              : `${detail}. Draft retained; verify the file before retrying.`,
    });
  } finally {
    entry.writing = false;
    if (entry.draft.status === "pending") scheduleFileEditSave(entry);
  }
}
