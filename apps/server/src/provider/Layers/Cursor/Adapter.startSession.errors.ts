/**
 * Start-failure mapping for the Grok Build provider (persisted kind `cursor`).
 *
 * Signed out, Grok Build 2.x never answers `authenticate` (plan L11), so its start is bounded by
 * `GROK_BUILD_AUTHENTICATE_TIMEOUT`. That timeout is a sign-in problem: classify it
 * `auth-or-quota` so no revive or replay runs against a signed-out CLI, as Antigravity does.
 *
 * Grok Build reopens saved sessions with `resumeFailurePolicy: "fail"` (it does load legacy
 * Cursor chats, see docs/validation/2026-12-23-grok-build-acp-qualification.md), so an agent
 * refusal while resuming gets a message that says what happened and what to do. A sign-in
 * refusal (`-32000` "Authentication required") is not a lost session and keeps the shared map.
 *
 * @module Cursor/Adapter.startSession.errors
 */
import type { ThreadId } from "@bigbud/contracts";
import type { CursorHost } from "./Provider.host.ts";
import type * as EffectAcpErrors from "effect-acp/errors";

import { type ProviderAdapterError, ProviderAdapterProcessError } from "../../Errors.ts";
import { mapAcpToAdapterError } from "../../acp/AcpAdapterSupport.ts";
import { isAcpAuthenticateTimeoutError } from "../../acp/AcpSessionRuntime.start.ts";
import { cursorHostLoginCommand } from "./Provider.host.ts";
import { PROVIDER } from "./Provider.shared.ts";

export const GROK_BUILD_SIGN_IN_DETAIL = `Grok Build did not finish signing in within 30 seconds. Run \`${cursorHostLoginCommand("grok-unified")}\` in a terminal on this machine, then retry.`;

/** ACP's "Authentication required" error code. */
const ACP_AUTH_REQUIRED_CODE = -32000;

export function grokBuildResumeFailedDetail(reason: string): string {
  return `Grok Build could not reopen this thread's saved session (${reason}). Start a new thread, or set the Grok Build binary path to the legacy Cursor CLI and retry.`;
}

export function mapCursorStartError(
  threadId: ThreadId,
  error: EffectAcpErrors.AcpError,
  context: { readonly host: CursorHost; readonly resuming: boolean } = {
    host: "legacy-cursor",
    resuming: false,
  },
): ProviderAdapterError {
  if (isAcpAuthenticateTimeoutError(error)) {
    return new ProviderAdapterProcessError({
      provider: PROVIDER,
      threadId,
      detail: GROK_BUILD_SIGN_IN_DETAIL,
      failureClass: "auth-or-quota",
      cause: error,
    });
  }
  if (
    context.host === "grok-unified" &&
    context.resuming &&
    error._tag === "AcpRequestError" &&
    error.code !== ACP_AUTH_REQUIRED_CODE
  ) {
    return new ProviderAdapterProcessError({
      provider: PROVIDER,
      threadId,
      detail: grokBuildResumeFailedDetail(error.errorMessage.trim() || `code ${error.code}`),
      cause: error,
    });
  }
  return mapAcpToAdapterError(PROVIDER, threadId, "session/start", error);
}
