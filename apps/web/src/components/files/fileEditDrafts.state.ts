import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import type {
  ProjectFileTextFormat,
  ProjectWriteFileDisposition,
} from "@bigbud/contracts/workspace/project";
import type { ProjectWriteFileProgress } from "@bigbud/contracts/workspace/projectWritePatch.ts";

export const MAX_EDIT_BYTES = 512 * 1024;
export const SAVE_DELAY_MS = 650;

/**
 * Autosave pause for a draft of `length` characters (review finding 13). The encode, diff and
 * hash run in the patch worker (E4d), but each save still copies the draft to it and moves the
 * file across the network, so large drafts wait for a longer pause in typing.
 */
export function saveDelayFor(length: number): number {
  if (length >= 32 * 1024 * 1024) return 5_000;
  if (length >= 4 * 1024 * 1024) return 2_500;
  if (length >= 512 * 1024) return 1_200;
  return SAVE_DELAY_MS;
}
export const fileEditEncoder = new TextEncoder();

export type DraftStatus = "saved" | "pending" | "saving" | "error" | "conflict";
export type WriteDisposition = ProjectWriteFileDisposition;

export interface FileEditDraft {
  readonly contents: string;
  readonly baseContents: string;
  readonly baseHash: string;
  readonly status: DraftStatus;
  /** Timestamp of the most recent acknowledged write, not an initial read. */
  readonly savedAt: number | null;
  readonly message: string | null;
  /** The server's structured SSH specifics for `message`; never persisted. */
  readonly sshDetails?: SshErrorDetails | null;
  readonly diskVerified: boolean;
  readonly retryAllowed: boolean;
  readonly verificationEpoch: number;
  readonly needsVerification: boolean;
  /** Remote targets: "saved" means the host acknowledged the write. */
  readonly remote: boolean;
  /** Bytes of `baseContents` on disk, when known (E4c: saves and limits use it). */
  readonly baseBytes?: number;
  /** A large save in flight: how far it has got (E4c). */
  readonly progress?: Omit<ProjectWriteFileProgress, "phase"> & {
    /** `sending`: from the app to the server, before the host sees anything. */
    readonly phase: Exclude<ProjectWriteFileProgress["phase"], "idle"> | "sending";
  };
  /** The draft holds a character the file's encoding can't: offer "Save as UTF-8" (E4c). */
  readonly saveAsUtf8?: boolean;
}

/** What the backend can save for this file (E4c), from the latest verified read. */
export interface DraftSaveCapability {
  /** Patch saves in the file's own encoding; false: whole UTF-8 saves only. */
  readonly patch: boolean;
  readonly maxBytes: number;
}

export interface FileEditAttempt {
  readonly contents: string;
  readonly baseHash: string;
  readonly hash: string;
  readonly operationId: string;
  readonly disposition: WriteDisposition;
}

export interface DraftEntry {
  readonly key: string;
  readonly cwd: string;
  readonly relativePath: string;
  readonly executionTargetId?: string;
  draft: FileEditDraft;
  timer: ReturnType<typeof setTimeout> | null;
  writing: boolean;
  readDuringWrite: boolean;
  revision: number;
  editingCount: number;
  disk: { contents: string; hash: string };
  failure?: FileEditAttempt;
  /** Set on Connect: the next verified read resumes the paused autosave. */
  resumeAfterRead?: boolean;
  /** E4c: how the base is stored on disk, and what the backend can save. */
  format?: ProjectFileTextFormat;
  capability?: DraftSaveCapability;
  /** E4c: "Save as UTF-8" writes this format instead of `format` (once the user chose it). */
  writeFormat?: ProjectFileTextFormat;
  /** The base hash whose re-encoded text was checked against the disk bytes. */
  verifiedBase?: string;
  /** E4d: cancels the patch build of the save in progress when a newer edit arrives. */
  patchAbort?: AbortController;
  /** A refusal no retry can fix stands: only "Check disk" re-offers Retry (4e45c7cfa7). */
  permanentRefusal?: boolean;
  /** The user pressed "Check disk" since that refusal. */
  checkDiskRequested?: boolean;
}

/** The largest draft a save may send for this entry. */
export function draftSaveLimit(entry: Pick<DraftEntry, "capability">): number {
  return entry.capability?.patch ? entry.capability.maxBytes : MAX_EDIT_BYTES;
}

export const fileEditEntries = new Map<string, DraftEntry>();
export const fileEditListeners = new Map<string, Set<() => void>>();

let afterDraftUpdate: ((entry: DraftEntry) => void) | null = null;

/** Lets the persistence module observe draft changes without a circular import. */
export function onFileEditDraftUpdated(listener: (entry: DraftEntry) => void): void {
  afterDraftUpdate = listener;
}

/** Unresolved attempts are retired explicitly, never merely by displaying matching bytes. */
export function updateFileEditDraft(entry: DraftEntry, draft: FileEditDraft): void {
  entry.draft = withoutStaleSshDetails(entry.draft, draft);
  afterDraftUpdate?.(entry);
  for (const listener of fileEditListeners.get(entry.key) ?? []) listener();
}

/**
 * SSH details belong to the message they arrived with: a new message that only carried the
 * previous draft's details forward (`...entry.draft`) drops them.
 */
export function withoutStaleSshDetails(
  previous: FileEditDraft,
  next: FileEditDraft,
): FileEditDraft {
  if (next.message === previous.message || next.sshDetails !== previous.sshDetails) return next;
  if (next.sshDetails === undefined) return next;
  const { sshDetails: _stale, ...rest } = next;
  return rest;
}

export function cancelFileEditTimer(entry: DraftEntry): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
}

/** Reads must start in the current write epoch to verify a settled attempt. */
export function getFileEditReadEpoch(key: string): number {
  return fileEditEntries.get(key)?.draft.verificationEpoch ?? 0;
}
