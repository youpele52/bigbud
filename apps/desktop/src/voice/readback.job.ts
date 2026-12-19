import type { ReadbackState, VoiceState } from "@bigbud/contracts/voice";
import type { SummaryLease } from "../backend/voiceSummary";
import type { WebContents } from "electron";
import { readbackTurnKey, type ReadbackUpdate } from "./readback.input";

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
  abort: AbortController;
  lease: Promise<SummaryLease | null> | undefined;
  boundary?: { promise: Promise<void>; resolve: () => void } | undefined;
};

// Only the owning window may display controls for a live playback job.
export function playbackStateFor(
  state: VoiceState,
  job: Job | undefined,
  recipient: WebContents,
): VoiceState {
  if (!job || job.owner === recipient || !state.readback) return state;
  const readback = { ...state.readback };
  readback.status = "idle";
  delete readback.job;
  delete readback.threadId;
  delete readback.turnId;
  delete readback.replayMessageId;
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

export function phraseBoundary() {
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
  {
    key,
    mode,
    owner,
    valid,
    input,
    summary,
  }: Pick<Job, "key" | "mode" | "owner" | "valid" | "input" | "summary">,
  registered?: Turn,
): Job {
  return {
    key,
    turnKey: readbackTurnKey(input),
    mode,
    owner,
    valid: () => valid() && (!registered || registered.valid()),
    input,
    offset: 0,
    base: 0,
    running: false,
    rerun: false,
    summary,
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
    replayMessageId: input.replay ? input.messageId : undefined,
    spokenBytes: 0,
    threadId: input.threadId,
    turnId: input.turnId,
    status: summary ? "summarizing" : "speaking",
    error: null,
  });
}
