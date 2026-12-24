import type { ThreadId } from "@bigbud/contracts";
import { Schema } from "effect";

import { isCodexModelSelectionError } from "../../../codex/codexAppServerManager.modelSelection.ts";
import {
  CodexRpcError,
  CodexSessionUnavailableError,
} from "../../../codex/codexAppServerManager.errors.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
  type ProviderAdapterError,
} from "../../Errors.ts";
import { PROVIDER, toMessage } from "./Adapter.types.ts";

/**
 * Only typed local pre-dispatch absence is evidence that the turn never started.
 */
export function toSessionError(
  threadId: ThreadId,
  cause: unknown,
): ProviderAdapterSessionNotFoundError | ProviderAdapterSessionClosedError | undefined {
  if (!(cause instanceof CodexSessionUnavailableError)) return undefined;
  if (cause.reason === "missing") {
    return new ProviderAdapterSessionNotFoundError({
      provider: PROVIDER,
      threadId,
      failureClass: "session-dead",
      cause,
    });
  }
  if (cause.reason === "closed") {
    return new ProviderAdapterSessionClosedError({
      provider: PROVIDER,
      threadId,
      failureClass: "session-dead",
      cause,
    });
  }
  return undefined;
}

function toModelSelectionError(
  operation: string,
  cause: unknown,
): ProviderAdapterValidationError | undefined {
  return isCodexModelSelectionError(cause)
    ? new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation,
        issue: cause.issue,
        failureClass: "invalid-request",
        cause,
      })
    : undefined;
}

export function toStartSessionError(
  threadId: ThreadId,
  cause: unknown,
): ProviderAdapterValidationError | ProviderAdapterProcessError {
  return (
    toModelSelectionError("startSession", cause) ??
    new ProviderAdapterProcessError({
      provider: PROVIDER,
      threadId,
      detail: toMessage(cause, "Failed to start Codex adapter session."),
      cause,
    })
  );
}

export function toRequestError(
  threadId: ThreadId,
  method: string,
  cause: unknown,
): ProviderAdapterError {
  if (Schema.is(ProviderAdapterValidationError)(cause) && cause.turnStartRefusal) return cause;
  const modelSelectionError = toModelSelectionError(method, cause);
  if (modelSelectionError) {
    return modelSelectionError;
  }
  const sessionError = toSessionError(threadId, cause);
  if (sessionError) {
    return sessionError;
  }
  return new ProviderAdapterRequestError({
    provider: PROVIDER,
    method,
    detail: toMessage(cause, `${method} failed`),
    ...(cause instanceof CodexRpcError && cause.delivery === "possibly-applied"
      ? { failureClass: "unsafe-to-replay" as const }
      : {}),
    cause,
  });
}
