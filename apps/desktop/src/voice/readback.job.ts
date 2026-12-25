import type { ReadbackState, VoiceState } from "@bigbud/contracts/voice";
import { randomUUID } from "node:crypto";
import type { TtsWorker } from "./ttsWorker";
import { localSummaryOwner, type SummaryLease } from "../backend/voiceSummary";
import { cleanupFailureReason, CleanupOperationError } from "../backend/backendCleanupChannel";
import type { WebContents } from "electron";
import { isShortReply, readbackTurnKey, type ReadbackUpdate } from "./readback.input";

export type Job = {
  owner: WebContents;
  valid: () => boolean;
  key: string;
  turnKey: string;
  mode: "full" | "summary";
  input: ReadbackUpdate;
  flush?: ReturnType<typeof setTimeout> | undefined;
  retried?: boolean;
  checkedVoice?: boolean;
  offset: number;
  base: number;
  running: boolean;
  rerun: boolean;
  summary: boolean;
  recovering: boolean;
  abort: AbortController;
  lease: Promise<SummaryLease | "no-model" | null> | undefined;
  boundary?: { promise: Promise<void>; resolve: () => void } | undefined;
};

// Only the owning window may display controls for a live playback job.
export function playbackStateFor(
  state: VoiceState,
  job: Pick<Job, "owner"> | undefined,
  recipient: WebContents,
): VoiceState {
  if (!job || job.owner === recipient || !state.readback) return state;
  const readback = { ...state.readback };
  readback.status = "idle";
  delete readback.job;
  delete readback.threadId;
  delete readback.turnId;
  delete readback.replayMessageId;
  delete readback.summaryRecovery;
  delete readback.spokenBytes;
  return { ...state, readback };
}

// A single retry per waiting cursor, not a trailing debounce: continuous
// revisions must not postpone speech and incomplete tokens must not poll.
export function retryClause(job: Job, pump: () => void) {
  if (job.flush || job.retried) return;
  job.flush = setTimeout(() => {
    job.flush = undefined;
    job.retried = true;
    pump();
  }, 500);
  job.flush.unref();
}

export function resetClause(job: Job) {
  clearTimeout(job.flush);
  job.flush = undefined;
  job.retried = false;
}

function phraseBoundary() {
  let resolveBoundary!: () => void;
  const boundary = {
    promise: new Promise<void>((resolve) => {
      resolveBoundary = resolve;
    }),
    resolve: () => resolveBoundary(),
  };
  return boundary;
}

export type Turn = Pick<Job, "key" | "owner" | "valid" | "mode" | "abort" | "lease"> & {
  job: string;
};

export function createJob(
  { key, mode, owner, valid, input }: Pick<Job, "key" | "mode" | "owner" | "valid" | "input">,
  registered?: Turn,
  recovering = false,
): Job {
  return {
    key,
    turnKey: readbackTurnKey(input),
    mode,
    owner,
    recovering,
    valid: () =>
      valid() && (!registered || registered.valid()) && (!recovering || localSummaryOwner(owner)),
    input,
    offset: 0,
    base: 0,
    running: false,
    rerun: false,
    summary: registered?.mode === "summary" && !isShortReply(input),
    abort: registered?.abort ?? new AbortController(),
    lease: registered?.lease,
  };
}

export function fenceKey(owner: WebContents, job: string) {
  return `${owner.id}:${job}`;
}

export function remember(keys: Set<string>, key: string) {
  keys.delete(key);
  keys.add(key);
  if (keys.size > 256) keys.delete(keys.values().next().value!);
}

export function showPlayback(view: ReadbackState, { input, summary }: Job) {
  Object.assign(view, {
    job: input.job,
    summaryRecovery: false,
    replayMessageId: input.replay ? input.messageId : undefined,
    spokenBytes: 0,
    threadId: input.threadId,
    turnId: input.turnId,
    status: summary ? "summarizing" : "speaking",
    error: null,
  });
}

/** Narrow a pinned lease, keeping a "no route" refusal diagnosable. */
export function requireSummaryLease(lease: SummaryLease | "no-model" | null | undefined) {
  if (lease && lease !== "no-model") return lease;
  throw new CleanupOperationError(lease || undefined);
}

export type FailedSummary = Pick<Job, "owner" | "turnKey" | "valid"> & { paged: boolean };

export function playbackError(
  view: ReadbackState,
  job: Job,
  cause?: unknown,
): FailedSummary | undefined {
  if (!job.summary) {
    view.error ??= "Readback unavailable. Check your local voice and audio output.";
    return;
  }
  if (job.input.summaryOverflow) view.error = "Reply too long to summarize.";
  else if (cleanupFailureReason(cause) === "no-model")
    view.error =
      "No text generation model is available yet. Finish a chat turn first, or choose one in Settings → AI.";
  view.error = `Summary unavailable. ${view.error ?? "Could not generate a summary."}`;
  if (!job.input.messageId) return;
  view.replayMessageId = job.input.messageId;
  view.summaryRecovery = true;
  return {
    owner: job.owner,
    valid: job.valid,
    turnKey: job.turnKey,
    paged: !!job.input.summaryOverflow,
  };
}

export function canReplayFailure(
  previous: Job | undefined,
  failure: FailedSummary | undefined,
  view: ReadbackState,
  owner: WebContents,
  input: ReadbackUpdate,
) {
  if (!localSummaryOwner(owner)) return false;
  // Continuation pages are validated by applyRevision against the original
  // owner, message, turn, and UTF-8 cursor; the initial grant is single-use.
  if (previous?.input.replay && previous.input.job === input.job)
    return previous.owner === owner && previous.recovering;
  return (
    failure?.owner === owner &&
    failure.valid() &&
    failure.turnKey === readbackTurnKey(input) &&
    view.summaryRecovery === true &&
    view.replayMessageId === input.messageId &&
    (input.final || failure.paged) &&
    !input.sourceOffset
  );
}

export function checkPlaybackVoice({ voice, voices, error }: ReadbackState) {
  if (!voices.length || (voice ? !voices.some((v) => v.id === voice) : error))
    throw new Error("Voice unavailable");
}

export async function speakPhrase(
  job: Job,
  worker: Pick<TtsWorker, "phrase">,
  view: ReadbackState,
  language: string,
  current: () => boolean,
  publish: () => void,
) {
  const { input, base } = job;
  const { voice, includeCode, includeUrls, includePaths } = view;
  const boundary = phraseBoundary();
  job.boundary = boundary;
  try {
    const response = await worker.phrase({
      id: randomUUID(),
      text: input.text,
      offset: job.offset,
      final: input.final,
      voice,
      rate: view.rate,
      includeInlineCode: view.includeInlineCode ?? true,
      includeCode,
      includeUrls,
      includePaths,
      language,
    });
    if (response.type === "spoken") {
      resetClause(job);
      job.offset = base + response.offset - job.base;
      if (current() && job.mode === "full") {
        view.spokenBytes = base + response.offset;
        publish();
      }
    }
    return response;
  } finally {
    if (job.boundary === boundary) job.boundary = undefined;
    boundary.resolve();
  }
}
