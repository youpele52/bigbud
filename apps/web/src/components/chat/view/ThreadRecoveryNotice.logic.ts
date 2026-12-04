import type { ThreadTurnStartRequest } from "../../../models/types/app.types";
import {
  isForkOnlyFailureClass,
  MANUAL_CONTINUE_FAILURE_CLASSES,
  type ServerTurnFailure,
} from "./ThreadRecoveryNotice.failure";

/** UI threshold for surfacing a failed start, not a server timeout. */
const SLOW_TURN_START_MS = 5_000;
/** How long the fresh-session warning stays visible after the turn started. */
export const FRESH_SESSION_NOTICE_VISIBLE_MS = 6_000;

export type ThreadRecoveryNoticeKind = "degraded" | "failed";
export type ThreadRecoveryNoticeTone = "warning" | "error";

export interface ThreadRecoveryNotice {
  readonly kind: ThreadRecoveryNoticeKind;
  readonly tone: ThreadRecoveryNoticeTone;
  readonly title: string;
  readonly description: string;
  /** Offer "Continue in a new thread" (server-side fork) after a failure. */
  readonly canContinueInNewThread: boolean;
}

export interface ThreadRecoveryNoticeDerivation {
  readonly notice: ThreadRecoveryNotice | null;
  /** Milliseconds until the derived notice can change without new input, if ever. */
  readonly nextChangeInMs: number | null;
}

/**
 * When this browser first saw a request and its settlement. Every duration is measured on this
 * one clock; server and command timestamps are never subtracted from the browser's time (D21).
 */
export interface TurnStartRequestClock {
  readonly requestKey: string;
  readonly observedAtMs: number;
  readonly settledObservedAtMs: number | null;
}

/** Keeps the first observation of a request, and records its settlement once. */
export function observeTurnStartRequest(
  previous: TurnStartRequestClock | undefined,
  request: ThreadTurnStartRequest | null | undefined,
  nowMs: number,
): TurnStartRequestClock | null {
  if (!request) return null;
  const requestKey = `${request.messageId}\0${request.requestedAt}`;
  const current =
    previous?.requestKey === requestKey
      ? previous
      : { requestKey, observedAtMs: nowMs, settledObservedAtMs: null };
  if (request.outcome === "pending" || current.settledObservedAtMs !== null) return current;
  return { ...current, settledObservedAtMs: nowMs };
}

const NOTICE_TONES: Record<ThreadRecoveryNoticeKind, ThreadRecoveryNoticeTone> = {
  degraded: "warning",
  failed: "error",
};

const notice = (kind: ThreadRecoveryNoticeKind, description: string): ThreadRecoveryNotice => ({
  kind,
  tone: NOTICE_TONES[kind],
  title: {
    degraded: "Continued in a fresh session",
    failed: "Could not reconnect",
  }[kind],
  description,
  canContinueInNewThread: kind === "failed",
});

const failedNotice = (failure: {
  readonly failureClass: string;
  readonly detail?: string | undefined;
}): ThreadRecoveryNoticeDerivation => ({
  notice: notice(
    "failed",
    failure.failureClass === "provider-unavailable"
      ? "The provider is not available (not installed, not executable, or disabled). Fix it in Settings, or continue in a new thread."
      : failure.failureClass === "unsafe-to-replay"
        ? "This turn could not be safely resumed automatically. Review and resolve the error above before sending again or continuing in a new thread."
        : isForkOnlyFailureClass(failure.failureClass)
          ? "This thread's provider session cannot be resumed. Continue in a new thread to keep working."
          : failure.failureClass === "invalid-request"
            ? // A classified rejection carries the provider's own reason (e.g. an
              // unsupported access mode); never guess it was a retired model.
              (failure.detail ??
              "The provider rejected this request (for example, the model is no longer offered). See the error above, or continue in a new thread and pick another model.")
            : "The turn did not start. See the error above for details.",
  ),
  nextChangeInMs: null,
});

/**
 * Shows failed starts and fresh-session replay, not routine connection progress or success.
 * A fork-only failure comes from server state, so it survives a reload.
 */
export function deriveThreadRecoveryNotice(input: {
  readonly request: ThreadTurnStartRequest | null | undefined;
  readonly clock: TurnStartRequestClock | null;
  readonly failure: ServerTurnFailure | null;
  readonly nowMs: number;
}): ThreadRecoveryNoticeDerivation {
  const { request, failure, nowMs } = input;
  if (request?.outcome === "pending") return { notice: null, nextChangeInMs: null };

  const steps = request?.recoverySteps ?? [];
  const observedAtMs = input.clock?.observedAtMs ?? nowMs;
  const settledAtMs = input.clock?.settledObservedAtMs ?? nowMs;
  const slow = steps.length > 0 || settledAtMs - observedAtMs >= SLOW_TURN_START_MS;
  const retried = request?.outcome === "started" && request.messageId === failure?.pendingMessageId;
  // A dead remote target is not a dead session: the remote-target notice offers Reconnect.
  if (failure?.remoteTarget !== undefined && !retried)
    return { notice: null, nextChangeInMs: null };
  if ((failure !== null && !retried) || request?.outcome === "failed") {
    const failureClass = retried ? "" : (failure?.failureClass ?? "");
    const shown =
      MANUAL_CONTINUE_FAILURE_CLASSES.has(failureClass) || (request?.outcome === "failed" && slow);
    return shown
      ? failedNotice({ failureClass, detail: retried ? undefined : failure?.detail })
      : { notice: null, nextChangeInMs: null };
  }
  const degraded = steps.some(
    (entry) => entry.step === "fresh-replay" && entry.outcome === "succeeded",
  );
  const remainingMs = settledAtMs + FRESH_SESSION_NOTICE_VISIBLE_MS - nowMs;
  if (!degraded || remainingMs <= 0) return { notice: null, nextChangeInMs: null };
  return {
    notice: notice(
      "degraded",
      "The provider session was lost. Earlier messages were replayed as text into a new session.",
    ),
    nextChangeInMs: remainingMs,
  };
}
