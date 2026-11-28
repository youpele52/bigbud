import { HEARTBEAT_TIMEOUT_MS } from "./sshOwnerPickerProof.client.session.heartbeat.ts";
import { isUnsentOwnerError } from "./sshOwnerPickerProof.client.session.queue.ts";
import {
  dialFailureOf,
  gateCodeOf,
  TRANSPORT_CODES,
} from "./sshOwnerPickerProof.client.session.targetGate.codes.ts";
import {
  type HandshakeAttempt,
  runHandshakeAttempt,
} from "./sshOwnerPickerProof.client.session.targetGate.wait.ts";

/**
 * A caller's folder list that timed out: a slow listing on a healthy host, or a silent loss?
 *
 * A target that is no longer `connected` (another request already lost its transport) is a
 * loss. Otherwise one heartbeat-style ping decides (`listTerminalShells` over the target's
 * existing master; it never dials), with the heartbeat's 5 s answer deadline from dispatch. It
 * may queue behind other requests hung on the same loss, so it waits up to 30 s to be sent; one
 * never sent says nothing about the host. An answer (any owner reply) keeps the list's own
 * `listTimedOut` and the host stays `connected`. A missed ping makes the timeout a transport
 * failure, so the list (replay-safe) waits behind the reconnect and runs again in its deadline.
 *
 * @module sshOwnerPickerProof.client.session.listTimeout
 */
/** Longest a liveness ping may wait in the session queue behind other requests. */
export const LIST_PING_QUEUE_MS = 30_000;

export async function classifyListTimeout(
  kind: string,
  error: unknown,
  ping: (attempt: HandshakeAttempt) => Promise<unknown>,
  connected: () => boolean,
  /** The list's caller: a caller that gave up gets its own timeout, with no ping. */
  signal?: AbortSignal,
): Promise<unknown> {
  if (kind !== "listFolders" || gateCodeOf(error) !== "listTimedOut") return error;
  if (signal?.aborted) return error;
  if (!connected()) return dialFailureOf(kind, error);
  return (await hostAnswers(ping, signal)) ? error : dialFailureOf(kind, error);
}

async function hostAnswers(
  ping: (attempt: HandshakeAttempt) => Promise<unknown>,
  signal: AbortSignal | undefined,
) {
  const controller = new AbortController();
  // The caller giving up withdraws the ping (queued or answered later, it decides nothing).
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await runHandshakeAttempt(ping, controller, {
      answerMs: HEARTBEAT_TIMEOUT_MS,
      queueWaitMs: LIST_PING_QUEUE_MS,
    });
    return true;
  } catch (failure) {
    if (isUnsentOwnerError(failure)) return true;
    const code = gateCodeOf(failure);
    return code === undefined || !TRANSPORT_CODES.has(code);
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}
