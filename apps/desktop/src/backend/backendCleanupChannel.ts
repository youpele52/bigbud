import type { Duplex } from "node:stream";
import { randomUUID } from "node:crypto";

const MAX_REQUEST_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024;
const MAX_LINE_BYTES = MAX_RESPONSE_BYTES + 1;
const MAX_OUTSTANDING = 4;
const REQUEST_TIMEOUT_MS = 1_750;
// Text generation runs a provider CLI. Cleanup matches dictation's 8 s wait; a summary leaves
// room for the server's 40 s fallback chain.
const CLEANUP_TIMEOUT_MS = 8_000;
const SUMMARY_TIMEOUT_MS = 45_000;
const DESTINATION_TIMEOUT_MS = 750;

type Reply =
  | { readonly requestId: string; readonly ok: true; readonly value: unknown }
  | { readonly requestId: string; readonly ok: false; readonly reason?: unknown };

/** A refused operation. Only the server's closed set of reasons is retained. */
export class CleanupOperationError extends Error {
  constructor(readonly reason?: "no-model") {
    super("Private cleanup operation unavailable");
  }
}

export const cleanupFailureReason = (error: unknown) =>
  error instanceof CleanupOperationError ? error.reason : undefined;
interface Pending {
  readonly summary: boolean;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly signal?: AbortSignal;
  readonly abort?: () => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

let channel: Duplex | null = null;
let carry = "";
let generation = 0;
export const backendCleanupGeneration = () => generation;
const pending = new Map<string, Pending>();

function sendCancel(stream: Duplex, targetRequestId: string): void {
  if (!stream.destroyed) {
    stream.write(
      `${JSON.stringify({ requestId: randomUUID(), operation: "cancel", targetRequestId })}\n`,
    );
  }
}

function rejectPending(): void {
  for (const [id, request] of pending) {
    clearTimeout(request.timer);
    if (request.abort) request.signal?.removeEventListener("abort", request.abort);
    request.reject(new Error("Private cleanup channel unavailable"));
    pending.delete(id);
  }
}

/** Attach only the inherited descriptor of the backend child this desktop process spawned. */
export function attachBackendCleanupChannel(stream: Duplex): () => void {
  detachBackendCleanupChannel();
  channel = stream;
  carry = "";
  const attachedGeneration = ++generation;
  const onData = (chunk: Buffer | string) => {
    if (channel !== stream || generation !== attachedGeneration) return;
    carry += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    if (Buffer.byteLength(carry) > MAX_LINE_BYTES && !carry.includes("\n")) {
      detachBackendCleanupChannel();
      return;
    }
    let end = carry.indexOf("\n");
    while (end >= 0) {
      const line = carry.slice(0, end);
      carry = carry.slice(end + 1);
      if (Buffer.byteLength(line) > MAX_RESPONSE_BYTES) {
        detachBackendCleanupChannel();
        return;
      }
      end = carry.indexOf("\n");
      try {
        const reply: unknown = JSON.parse(line);
        if (!reply || typeof reply !== "object") continue;
        const candidate = reply as Reply;
        if (typeof candidate.requestId !== "string") continue;
        const request = pending.get(candidate.requestId);
        if (!request) continue;
        pending.delete(candidate.requestId);
        clearTimeout(request.timer);
        if (request.abort) request.signal?.removeEventListener("abort", request.abort);
        if (candidate.ok === true) request.resolve(candidate.value);
        else
          request.reject(
            new CleanupOperationError(candidate.reason === "no-model" ? "no-model" : undefined),
          );
      } catch {
        // Malformed private-channel messages are discarded without logging their contents.
      }
    }
  };
  const onClose = () => {
    if (channel === stream && generation === attachedGeneration) detachBackendCleanupChannel();
  };
  stream.setEncoding("utf8");
  stream.on("data", onData);
  stream.once("close", onClose);
  stream.once("end", onClose);
  stream.once("error", onClose);
  return onClose;
}

export function detachBackendCleanupChannel(): void {
  const previous = channel;
  channel = null;
  carry = "";
  generation++;
  rejectPending();
  previous?.removeAllListeners("data");
}

export function requestBackendCleanupChannel(
  operation: "destination" | "cleanup" | "summary-begin" | "summary",
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const stream = channel;
  if (!stream || stream.destroyed || signal?.aborted)
    return Promise.reject(new Error("Private cleanup channel unavailable"));
  if (
    pending.size >= MAX_OUTSTANDING ||
    (operation === "summary" && Array.from(pending.values()).some((request) => request.summary))
  )
    return Promise.reject(new Error("Private cleanup request capacity reached"));
  const requestId = randomUUID();
  const body = JSON.stringify({ requestId, operation, ...payload });
  if (Buffer.byteLength(body) > MAX_REQUEST_BYTES)
    return Promise.reject(new Error("Private cleanup request too large"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => {
        const request = pending.get(requestId);
        if (!request) return;
        pending.delete(requestId);
        if (request.abort) request.signal?.removeEventListener("abort", request.abort);
        sendCancel(stream, requestId);
        reject(new Error("Private cleanup request timed out"));
      },
      operation === "destination"
        ? DESTINATION_TIMEOUT_MS
        : operation === "summary"
          ? SUMMARY_TIMEOUT_MS
          : operation === "cleanup"
            ? CLEANUP_TIMEOUT_MS
            : REQUEST_TIMEOUT_MS,
    );
    const request: Pending = {
      summary: operation === "summary",
      resolve,
      reject,
      timer,
      ...(signal ? { signal } : {}),
      ...(signal
        ? {
            abort: () => {
              pending.delete(requestId);
              clearTimeout(timer);
              sendCancel(stream, requestId);
              reject(new Error("Private cleanup request cancelled"));
            },
          }
        : {}),
    };
    pending.set(requestId, request);
    if (request.abort) signal?.addEventListener("abort", request.abort, { once: true });
    stream.write(`${body}\n`, (error) => {
      if (!error || !pending.delete(requestId)) return;
      clearTimeout(timer);
      if (request.abort) signal?.removeEventListener("abort", request.abort);
      reject(new Error("Private cleanup channel unavailable"));
    });
  });
}
