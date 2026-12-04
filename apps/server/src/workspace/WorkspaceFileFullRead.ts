/**
 * E4b chunked full reads, shared by both remote transports (D11).
 *
 * A read takes the file part by part (about 1 MiB each), copying into one buffer of the
 * reported size and hashing as it goes. Every part reports the file's version; the host's
 * own whole-file SHA-256 comes with the last part (agent lease) or from a final digest step
 * (Direct SSH). A changed version or size, a refused part that means "changed", or a host
 * hash that differs from the bytes received restarts the read, at most
 * `FULL_READ_MAX_ATTEMPTS` times; then the read fails typed. Between parts the read yields
 * to the event loop and honours its signal, and each part is a separate bulk request on its
 * transport, so terminal traffic is served between parts.
 *
 * @module WorkspaceFileFullRead
 */
import { createHash } from "node:crypto";

import type { HostWriteAccess } from "../workspace-runtime/fileEditCapability.ts";
import { fullReadBudget, type FullReadBudget } from "./WorkspaceFileFullRead.budget.ts";
import { SNIFF_BYTES, sniffWorkspaceFile } from "./WorkspaceFileText.sniff.ts";

const MiB = 1024 * 1024;
/** User decision (E4, 28 November 2026): the largest file each transport reads whole. */
export const REMOTE_AGENT_FULL_READ_MAX_BYTES = 1024 * MiB;
export const DIRECT_SSH_FULL_READ_MAX_BYTES = 256 * MiB;
/**
 * The decoded text travels to the app as one JSON reply unless the app asks for parts (E4d).
 * Without parts, no file above this many bytes, and no text whose JSON string takes more
 * UTF-8 bytes, is sent whole: it opens read only, `tooLarge`, naming this limit.
 */
export const FULL_READ_TEXT_DELIVERY_MAX_BYTES = 128 * MiB;
export const FULL_READ_MAX_ATTEMPTS = 3;
/** Wait before restart `n` (1-based): a writer mid-burst usually settles within this. */
export const FULL_READ_RETRY_BACKOFF_MS = 150;
/** Bytes the host hashes per digest step (Direct SSH): a few seconds at worst per step. */
export const FULL_READ_DIGEST_SEGMENT_BYTES = 32 * MiB;
/** Longest a whole read may take, across its attempts. */
export const FULL_READ_DEADLINE_MS = 10 * 60_000;

/** The read didn't finish within `FULL_READ_DEADLINE_MS`. */
export class WorkspaceFullReadTimedOutError extends Error {
  readonly _tag = "WorkspaceFullReadTimedOutError";
  constructor() {
    super("Reading the file took too long. Try again.");
    this.name = "WorkspaceFullReadTimedOutError";
  }
}

/** A part a transport returned. `version` is opaque and compared for equality only. */
export interface FullReadPart {
  readonly bytes: Uint8Array;
  readonly sizeBytes: number;
  readonly version: string;
  /** The host's write verdict, first part only. */
  readonly access?: HostWriteAccess;
  /** The host's whole-file SHA-256 (hex), on the final part when the transport has it. */
  readonly sha256?: string;
}

export interface FullReadDigest {
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly version: string;
}

/** Thrown by a transport for a refused part that means "the file changed: start again". */
export class FullReadChangedSignal extends Error {
  constructor(cause?: unknown) {
    super("The file changed while it was being read.", { cause });
  }
}

/** One digest step: the host's SHA-256 of `length` bytes from `offset` (clipped at the end). */
export interface FullReadSegment {
  readonly offset: number;
  readonly length: number;
}

export interface FullReadPort {
  readonly partBytes: number;
  readonly readPart: (
    input: { readonly offset: number; readonly attempt: number },
    signal: AbortSignal | undefined,
  ) => Promise<FullReadPart>;
  /** The host digest step, for transports whose parts don't carry the final hash. */
  readonly digest?: (
    segment: FullReadSegment,
    signal: AbortSignal | undefined,
  ) => Promise<FullReadDigest>;
  /** Drops a host-side lease the read stopped using early (best effort, never throws). */
  readonly release?: (input: { readonly attempt: number }) => void;
}

/** The file kept changing through every attempt. */
export class WorkspaceFileChangedDuringReadError extends Error {
  readonly _tag = "WorkspaceFileChangedDuringReadError";
  constructor(readonly attempts: number) {
    super(`The file kept changing while it was being read (${attempts} attempts). Try again.`);
    this.name = "WorkspaceFileChangedDuringReadError";
  }
}

export type FullReadOutcome =
  /** Every byte, verified against the host's hash. Call `release` once it's decoded. */
  | {
      readonly kind: "complete";
      readonly bytes: Uint8Array;
      readonly sha256: string;
      readonly access: HostWriteAccess;
      readonly release?: () => void;
    }
  /** Above `maxBytes`: only the first part was read. */
  | {
      readonly kind: "tooLarge";
      readonly head: Uint8Array;
      readonly sizeBytes: number;
      readonly limitBytes: number;
      readonly access: HostWriteAccess;
    }
  /** The first 1 KiB is binary: nothing more was read. */
  | { readonly kind: "binary"; readonly sizeBytes: number; readonly access: HostWriteAccess }
  /** The file changed through every attempt: the latest first part, read only. */
  | {
      readonly kind: "changing";
      readonly head: Uint8Array;
      readonly sizeBytes: number;
      readonly access: HostWriteAccess;
    };

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Waits `ms`, or rejects with the signal's reason once it aborts. */
function backoff(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

interface AttemptOptions {
  readonly maxBytes: number;
  readonly deliveryMaxBytes?: number | undefined;
  readonly signal: AbortSignal | undefined;
  readonly budget: FullReadBudget;
  /** Told of every first part, so a file that never settles can still show its start. */
  readonly onFirstPart: (part: FullReadPart) => void;
}

/** One attempt; a host lease it leaves unfinished is released, and so is its budget. */
async function attemptRead(
  port: FullReadPort,
  attempt: number,
  options: AttemptOptions,
): Promise<FullReadOutcome | "changed"> {
  let finished = false;
  let release: (() => void) | undefined;
  try {
    const outcome = await readAttempt(port, attempt, options, (held) => (release = held));
    finished = outcome !== "changed" && outcome.kind === "complete";
    if (outcome !== "changed" && outcome.kind === "complete" && release)
      return { ...outcome, release };
    return outcome;
  } finally {
    if (!finished) {
      release?.();
      port.release?.({ attempt });
    }
  }
}

async function readAttempt(
  port: FullReadPort,
  attempt: number,
  { maxBytes, deliveryMaxBytes, signal, budget, onFirstPart }: AttemptOptions,
  hold: (release: () => void) => void,
): Promise<FullReadOutcome | "changed"> {
  const first = await port.readPart({ offset: 0, attempt }, signal);
  onFirstPart(first);
  const access = first.access ?? {};
  const { sizeBytes, version } = first;
  const limitBytes = Math.min(maxBytes, deliveryMaxBytes ?? FULL_READ_TEXT_DELIVERY_MAX_BYTES);
  if (sniffWorkspaceFile(first.bytes.subarray(0, SNIFF_BYTES)).kind === "binary")
    return { kind: "binary", sizeBytes, access };
  if (sizeBytes > limitBytes)
    return { kind: "tooLarge", head: first.bytes, sizeBytes, limitBytes, access };
  // A part shorter or longer than the file's reported size allows: the file changed under
  // it (the first part is already recorded, so a file that never settles still shows).
  const misfit = (part: FullReadPart, at: number) =>
    part.bytes.byteLength !== Math.min(port.partBytes, Math.max(0, sizeBytes - at));
  if (misfit(first, 0)) return "changed";
  if (first.bytes.byteLength < sizeBytes) hold(await budget.acquire(sizeBytes, signal));
  const bytes = new Uint8Array(sizeBytes);
  const hash = createHash("sha256");
  let offset = 0;
  let part = first;
  for (;;) {
    bytes.set(part.bytes, offset);
    hash.update(part.bytes);
    offset += part.bytes.byteLength;
    if (offset >= sizeBytes) break;
    await yieldToEventLoop();
    signal?.throwIfAborted();
    part = await port.readPart({ offset, attempt }, signal);
    if (part.version !== version || part.sizeBytes !== sizeBytes) return "changed";
    if (misfit(part, offset)) return "changed";
  }
  const sha256 = hash.digest("hex");
  const complete = { kind: "complete", bytes, sha256, access } as const;
  if (part.sha256 !== undefined) return part.sha256 === sha256 ? complete : "changed";
  if (!port.digest) throw new Error("The host did not report the file's hash.");
  const same = await hostSegmentsMatch(port.digest, bytes, version, signal);
  return same ? complete : "changed";
}

/** Compares the host's hash of every segment with the bytes received, step by step. */
async function hostSegmentsMatch(
  digest: NonNullable<FullReadPort["digest"]>,
  bytes: Uint8Array,
  version: string,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  const length = FULL_READ_DIGEST_SEGMENT_BYTES;
  for (let offset = 0; offset === 0 || offset < bytes.byteLength; offset += length) {
    signal?.throwIfAborted();
    const host = await digest({ offset, length }, signal);
    if (host.version !== version || host.sizeBytes !== bytes.byteLength) return false;
    const received = createHash("sha256").update(bytes.subarray(offset, offset + length));
    if (host.sha256 !== received.digest("hex")) return false;
    await yieldToEventLoop();
  }
  return true;
}

export interface FullReadOptions {
  readonly maxBytes: number;
  /**
   * What the app can be sent (default `FULL_READ_TEXT_DELIVERY_MAX_BYTES`, one JSON reply);
   * E4d parts delivery raises it to `maxBytes`.
   */
  readonly deliveryMaxBytes?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Defaults to the process-wide budget. */
  readonly budget?: FullReadBudget;
  readonly deadlineMs?: number;
}

/**
 * Reads a whole file through `port`, restarting on a change (see the module comment). A
 * file that changed through every attempt resolves `changing` with its latest first part;
 * one refused as changed before any first part arrived fails typed.
 */
export async function readFullFile(
  port: FullReadPort,
  options: FullReadOptions,
): Promise<FullReadOutcome> {
  const deadline = AbortSignal.timeout(options.deadlineMs ?? FULL_READ_DEADLINE_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  let latest: FullReadPart | undefined;
  const attemptOptions: AttemptOptions = {
    maxBytes: options.maxBytes,
    deliveryMaxBytes: options.deliveryMaxBytes,
    signal,
    budget: options.budget ?? fullReadBudget,
    onFirstPart: (part) => (latest = part),
  };
  try {
    for (let attempt = 1; attempt <= FULL_READ_MAX_ATTEMPTS; attempt += 1) {
      signal.throwIfAborted();
      if (attempt > 1) await backoff(FULL_READ_RETRY_BACKOFF_MS * (attempt - 1), signal);
      try {
        const outcome = await attemptRead(port, attempt, attemptOptions);
        if (outcome !== "changed") return outcome;
      } catch (cause) {
        if (!(cause instanceof FullReadChangedSignal)) throw cause;
      }
    }
  } catch (cause) {
    if (deadline.aborted && !options.signal?.aborted) throw new WorkspaceFullReadTimedOutError();
    throw cause;
  }
  if (!latest) throw new WorkspaceFileChangedDuringReadError(FULL_READ_MAX_ATTEMPTS);
  const head = latest.bytes.subarray(0, Math.min(latest.bytes.byteLength, latest.sizeBytes));
  return { kind: "changing", head, sizeBytes: latest.sizeBytes, access: latest.access ?? {} };
}
