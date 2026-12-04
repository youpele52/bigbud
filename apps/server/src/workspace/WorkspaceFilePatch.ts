/**
 * E4c patch saves, the same on both transports (remote file editing plan, decision 2):
 * begin an upload bound to the base and the declared result, send the inserted bytes in parts,
 * have the host compose the result beside the target in bounded steps, then commit it (D13).
 *
 * A lost connection is resumed, not restarted: after the port reconnects, `begin` names the
 * upload again and the host answers what it holds (the agent and the owner re-attach to the
 * staged bytes even after a restart), so the next part starts at the last acknowledged byte.
 * The commit is never sent twice blindly: when its reply is lost, a status query decides
 * (committed, still composed and safe to commit, or unknown), and an unknown outcome goes to
 * the app's read-back resolution (D6).
 *
 * @module WorkspaceFilePatch
 */

export type PatchRefusal =
  | "conflict"
  | "insufficientSpace"
  | "hardLinked"
  | "fileNotWritable"
  | "folderNotWritable"
  | "extendedAttributes"
  | "foreignOwner"
  | "uploadUnknown"
  | "outOfOrder"
  | "patchMismatch"
  | "hostToolUnavailable"
  | "outcomeUnknown"
  | "notRegular"
  | "busy"
  | "invalid"
  | "tooLarge"
  | "tooManySaves";

/**
 * Refusals a host gives only after checking, before it writes anything, so they are reliable
 * even in reply to a commit. Any other refusal to a commit (an upload the host no longer knows,
 * a mismatch, an invalid request) can follow a commit that already landed: it is an unknown
 * outcome (review finding 5).
 */
export const PRECOMMIT_REFUSALS: ReadonlySet<PatchRefusal> = new Set<PatchRefusal>([
  "insufficientSpace",
  "hardLinked",
  "fileNotWritable",
  "folderNotWritable",
  "extendedAttributes",
  "foreignOwner",
  "notRegular",
  "busy",
  "hostToolUnavailable",
  "tooLarge",
  "tooManySaves",
]);

export interface PatchState {
  /** Opaque, issued by the host; empty on a refusal before any upload existed. */
  readonly uploadId: string;
  readonly state: "uploading" | "composing" | "composed" | "committed" | "aborted";
  readonly received: number;
  readonly composed: number;
  readonly refusal?: PatchRefusal | undefined;
  readonly currentSha256?: string | undefined;
  readonly resultSha256?: string | undefined;
}

/** One transport's steps. A thrown error is a failed request; `isTransient` says if it may resume. */
export interface PatchPort {
  /** Inserted bytes per part request. */
  readonly partBytes: number;
  begin(resume: string | undefined): Promise<PatchState>;
  part(uploadId: string, offset: number, data: Uint8Array): Promise<PatchState>;
  compose(uploadId: string): Promise<PatchState>;
  commit(uploadId: string): Promise<PatchState>;
  status(uploadId: string): Promise<PatchState>;
  abort(uploadId: string): Promise<void>;
  isTransient(cause: unknown): boolean;
}

export type PatchSaveOutcome =
  | { readonly kind: "saved"; readonly resultSha256: string }
  | { readonly kind: "conflict"; readonly currentSha256?: string | undefined }
  | { readonly kind: "refused"; readonly refusal: PatchRefusal }
  /** Nothing was published (a refusal mid-way, a mismatch, or the connection never came back). */
  | { readonly kind: "failed"; readonly detail: string; readonly cause?: unknown }
  /** The commit may have landed: read back before anything else (D6). */
  | { readonly kind: "unknown"; readonly cause?: unknown };

export type PatchProgressPhase = "uploading" | "writing" | "committing";

export interface PatchSaveOptions {
  readonly inserted: Uint8Array;
  readonly resultSha256: string;
  readonly resultSize: number;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: (phase: PatchProgressPhase, done: number, total: number) => void;
  /** Reconnect attempts across the whole save (each after a growing pause). */
  readonly maxResumes?: number;
  readonly resumeDelayMs?: (attempt: number) => number;
}

const DEFAULT_RESUMES = 6;
/** Uploads the host forgot (its staged files vanished) are started over at most this often. */
const MAX_RESTARTS = 2;
const defaultDelay = (attempt: number) => Math.min(250 * 2 ** attempt, 4_000);
const sleep = (ms: number, signal: AbortSignal | undefined) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

class Settled extends Error {
  constructor(readonly outcome: PatchSaveOutcome) {
    super(outcome.kind);
  }
}

/** Runs one patch save to its outcome (see the module comment). */
export async function runPatchSave(
  port: PatchPort,
  options: PatchSaveOptions,
): Promise<PatchSaveOutcome> {
  const { inserted, signal } = options;
  const maxResumes = options.maxResumes ?? DEFAULT_RESUMES;
  const delay = options.resumeDelayMs ?? defaultDelay;
  let resumes = 0;
  let uploadId: string | undefined;
  let restarts = 0;
  let committing = false;
  // A hard bound on host requests, so no answer pattern can loop forever (review finding 4):
  // every part up to three times per pass, a compose step per MiB, and room for the rest.
  const parts = Math.ceil(inserted.length / Math.max(1, port.partBytes));
  let requestsLeft =
    (MAX_RESTARTS + 1) * (3 * parts + Math.ceil(options.resultSize / 2 ** 20)) + 64;

  /** Runs a step; a transient failure waits and reports it, so the caller re-syncs. */
  const attempt = async <A>(run: () => Promise<A>): Promise<A | "lost"> => {
    signal?.throwIfAborted();
    if (--requestsLeft < 0)
      throw new Settled(
        committing
          ? { kind: "unknown" }
          : { kind: "failed", detail: "The host didn't finish the save, so nothing was written." },
      );
    try {
      return await run();
    } catch (cause) {
      if (!port.isTransient(cause) || signal?.aborted) throw cause;
      if (resumes >= maxResumes)
        throw new Settled({ kind: "failed", detail: "The SSH host didn't come back.", cause });
      await sleep(delay(resumes), signal);
      resumes += 1;
      return "lost";
    }
  };

  const settleRefusal = (state: PatchState): never => {
    const refusal = state.refusal ?? "invalid";
    if (committing && refusal === "conflict" && state.currentSha256 === options.resultSha256)
      // The target already holds the result: this commit (or its lost first try) landed.
      throw new Settled({ kind: "saved", resultSha256: options.resultSha256 });
    if (committing && refusal !== "conflict" && !PRECOMMIT_REFUSALS.has(refusal))
      throw new Settled({ kind: "unknown" });
    if (refusal === "conflict")
      throw new Settled({ kind: "conflict", currentSha256: state.currentSha256 });
    if (refusal === "patchMismatch")
      throw new Settled({
        kind: "failed",
        detail: "The edits didn't produce the expected file on the host, so nothing was written.",
      });
    if (refusal === "outcomeUnknown") throw new Settled({ kind: "unknown" });
    throw new Settled({ kind: "refused", refusal });
  };

  /** Drops the upload so the next `begin` starts a fresh one (bounded). */
  const restart = () => {
    if (restarts >= MAX_RESTARTS)
      throw new Settled({
        kind: "failed",
        detail: "The host kept losing the save's staged bytes, so nothing was written.",
      });
    restarts += 1;
    uploadId = undefined;
  };

  /** Begins or re-attaches; an upload the host forgot starts over (bounded). */
  const sync = async (): Promise<PatchState> => {
    for (;;) {
      const state = await attempt(() => port.begin(uploadId));
      if (state === "lost") continue;
      if (state.refusal === "uploadUnknown" && uploadId !== undefined) {
        restart();
        continue;
      }
      if (state.refusal) settleRefusal(state);
      uploadId = state.uploadId;
      return state;
    }
  };

  try {
    let state = await sync();
    for (;;) {
      // Upload from what the host holds.
      while (state.state === "uploading" && state.received < inserted.length) {
        const offset = state.received;
        options.onProgress?.("uploading", offset, inserted.length);
        const next = await attempt(() =>
          port.part(uploadId!, offset, inserted.subarray(offset, offset + port.partBytes)),
        );
        if (next !== "lost" && next.refusal === "uploadUnknown") restart();
        if (next === "lost" || next.refusal === "uploadUnknown") state = await sync();
        else if (next.refusal === "outOfOrder") state = { ...next, refusal: undefined };
        else if (next.refusal) settleRefusal(next);
        else state = next;
      }
      options.onProgress?.("uploading", inserted.length, inserted.length);
      // Compose to the end.
      while (state.state !== "composed" && state.state !== "committed") {
        options.onProgress?.("writing", state.composed, options.resultSize);
        const next = await attempt(() => port.compose(uploadId!));
        if (next !== "lost" && next.refusal === "uploadUnknown") restart();
        if (next === "lost" || next.refusal === "uploadUnknown") state = await sync();
        else if (next.refusal === "outOfOrder")
          state = { ...next, state: "uploading", refusal: undefined };
        else if (next.refusal) settleRefusal(next);
        else state = next;
        if (state.state === "uploading" && state.received < inserted.length) break;
      }
      if (state.state === "composed" || state.state === "committed") break;
    }
    options.onProgress?.("committing", options.resultSize, options.resultSize);
    committing = true;
    for (;;) {
      if (state.state === "committed") break;
      const committed = await attempt(() => port.commit(uploadId!));
      if (committed !== "lost") {
        if (committed.refusal) settleRefusal(committed);
        state = committed;
        continue;
      }
      // The commit's reply was lost: only the host's own answer may decide.
      const status = await attempt(() => port.status(uploadId!));
      if (status === "lost" || status.refusal) throw new Settled({ kind: "unknown" });
      if (status.state !== "composed" && status.state !== "committed")
        throw new Settled({ kind: "unknown" });
      state = status;
    }
    if (state.resultSha256 !== undefined && state.resultSha256 !== options.resultSha256)
      return { kind: "unknown" };
    return { kind: "saved", resultSha256: options.resultSha256 };
  } catch (cause) {
    const outcome = cause instanceof Settled ? cause.outcome : undefined;
    // Once the commit was sent, nothing may touch the staged files except the host's own
    // answer: an unexplained failure there is an unknown outcome.
    if (committing && outcome?.kind !== "conflict" && outcome?.kind !== "refused")
      return outcome?.kind === "failed" || !outcome ? { kind: "unknown", cause } : outcome;
    if (uploadId !== undefined && outcome?.kind !== "unknown")
      await port.abort(uploadId).catch(() => undefined);
    if (outcome) return outcome;
    throw cause;
  }
}
