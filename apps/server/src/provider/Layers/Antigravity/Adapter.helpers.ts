/**
 * AntigravityAdapter types and shared helpers: session context, resume cursor, failure mapping
 * and native mode selection (plan Phase 3, adapter behaviour 1–3).
 *
 * Structure follows `Layers/Devin/Adapter.helpers.ts`.
 *
 * @module AntigravityAdapter.helpers
 */
import {
  type ApprovalRequestId,
  type EventId,
  type ProviderInteractionMode,
  type ProviderSession,
  type ProviderRuntimeEvent,
  type ThreadId,
  type TurnId,
} from "@bigbud/contracts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import { Effect, Schema, type Fiber, type Scope } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";

import {
  ProviderAdapterProcessError,
  ProviderAdapterValidationError,
  type ProviderAdapterError,
} from "../../Errors.ts";
import { mapAcpPromptToAdapterError, mapAcpToAdapterError } from "../../acp/AcpAdapterSupport.ts";
import type { AcpSessionRuntimeShape } from "../../acp/AcpSessionRuntime.ts";
import type { AcpSessionModeState } from "../../acp/AcpRuntimeModel.ts";
import type { AcpTurnState } from "../../acp/AcpTurnSettlement.ts";
import type { PendingApproval, PendingUserInput } from "../../acp/acpPendingRequests.ts";
import { ACP_PLAN_MODE_ALIASES, findModeByAliases, isPlanMode } from "../../acp/acpSessionModes.ts";
import { selectedNativeOption } from "../../providerModeGroups.native.ts";
import {
  ANTIGRAVITY_SIGN_IN_INSTRUCTION,
  classifyAntigravityStartFailure,
  isAntigravitySignInRequiredError,
} from "../../acp/AntigravityAcpSupport.ts";
import type { makeAntigravityUpdateStepsTracker } from "../../acp/AntigravityProtocol.plans.ts";
import { ANTIGRAVITY_DEFAULT_MODE_ID, ANTIGRAVITY_SELECTABLE_MODE_IDS } from "./Provider.modes.ts";

export const PROVIDER = "antigravity" as const;
export const ANTIGRAVITY_RESUME_VERSION = 1 as const;
/** G5: agy 1.6.1 names its modes `default`, `accept-edits`, `auto` and `plan`. */
export const ANTIGRAVITY_MODE_CONFIG_ID = "mode";
/**
 * Native modes the legacy values never select (D4): permissions are answered from bigbud's
 * policy. A native selection may still name `accept-edits` or `auto` (published with
 * `requiresAccess: "full-access"`).
 */
const NEVER_SELECTED_MODE_IDS = new Set(["auto", "accept-edits", "yolo", "auto_edit"]);

/**
 * Shown when a resume fails (D5). Neutral: the adapter cannot tell a revive at turn start from
 * an access-mode relaunch, and either way the thread continues from its transcript.
 */
export const ANTIGRAVITY_RESUME_FAILED_DETAIL =
  "Could not resume the Antigravity session; continuing from the transcript.";
export const ANTIGRAVITY_AUTHENTICATE_TIMEOUT_DETAIL =
  "Antigravity did not confirm the Google sign-in in time. Run `agy login` in a terminal on this machine, then try again.";
export const ANTIGRAVITY_REFUSAL_DETAIL =
  "Antigravity refused the request (stop reason `refusal`). This usually means the account's quota or usage limit was reached.";

export interface AntigravityEventStamp {
  readonly eventId: EventId;
  readonly createdAt: string;
}

export interface AntigravitySessionContext extends AcpTurnState {
  readonly threadId: ThreadId;
  readonly sessionEpoch: number;
  session: ProviderSession;
  readonly scope: Scope.Closeable;
  readonly acp: AcpSessionRuntimeShape;
  readonly orchestrationBridgeCleanup?: () => Promise<void>;
  notificationFiber: Fiber.Fiber<void, never> | undefined;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  readonly pendingUserInputs: Map<ApprovalRequestId, PendingUserInput>;
  readonly turns: Array<{ id: TurnId; items: Array<unknown> }>;
  readonly profileDirectory: string;
  readonly nativeSessionId: string;
  readonly updateSteps: ReturnType<typeof makeAntigravityUpdateStepsTracker>;
  lastPlanFingerprint: string | undefined;
  activeTurnId: TurnId | undefined;
  /** Set after a resume until the first bigbud prompt: turn updates then mean agy continued. */
  awaitingFirstPrompt: boolean;
  resumedTurnCancelled: boolean;
  /** Session updates that arrived with no active turn (logged, never published). */
  idleUpdateCount: number;
  stopped: boolean;
}

export interface AntigravityRuntimeEventDeps {
  readonly makeEventStamp: () => Effect.Effect<AntigravityEventStamp>;
  readonly offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.Effect<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseAntigravityResume(raw: unknown): { sessionId: string } | undefined {
  if (!isRecord(raw) || raw.schemaVersion !== ANTIGRAVITY_RESUME_VERSION) return undefined;
  if (typeof raw.sessionId !== "string" || !raw.sessionId.trim()) return undefined;
  return { sessionId: raw.sessionId.trim() };
}

/**
 * The native mode for a turn: the native selection when agy offers it, else `plan` for the
 * plan interaction mode and `default` otherwise (D4). `undefined` when already current.
 */
export function resolveAntigravityModeId(
  interactionMode: ProviderInteractionMode | undefined,
  modeState: AcpSessionModeState | undefined,
  providerModeSelection?: ProviderModeSelection,
): string | undefined {
  if (!modeState) return undefined;
  const selected = selectedNativeOption(providerModeSelection);
  if (
    selected !== undefined &&
    ANTIGRAVITY_SELECTABLE_MODE_IDS.has(selected) &&
    modeState.availableModes.some((mode) => mode.id === selected)
  ) {
    return selected === modeState.currentModeId ? undefined : selected;
  }
  const target =
    interactionMode === "plan"
      ? (modeState.availableModes.find((mode) => isPlanMode(mode)) ??
        findModeByAliases(modeState.availableModes, ACP_PLAN_MODE_ALIASES))
      : modeState.availableModes.find((mode) => mode.id === ANTIGRAVITY_DEFAULT_MODE_ID);
  if (!target || NEVER_SELECTED_MODE_IDS.has(target.id)) return undefined;
  return target.id === modeState.currentModeId ? undefined : target.id;
}

/** Selects the native mode through `set_config_option("mode", …)`, as G5 recorded. */
export function applyAntigravityMode(
  runtime: AcpSessionRuntimeShape,
  interactionMode: ProviderInteractionMode | undefined,
  providerModeSelection?: ProviderModeSelection,
): Effect.Effect<void, EffectAcpErrors.AcpError> {
  return Effect.gen(function* () {
    const modeId = resolveAntigravityModeId(
      interactionMode,
      yield* runtime.getModeState,
      providerModeSelection,
    );
    if (modeId === undefined) return;
    yield* runtime.setConfigOption(ANTIGRAVITY_MODE_CONFIG_ID, modeId);
  });
}

const isRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

/** Model selection failures happen before the prompt: the message was not submitted. */
export function mapAntigravityModelSelectionError(
  threadId: ThreadId,
  operation: "startSession" | "sendTurn",
  cause: EffectAcpErrors.AcpError,
): ProviderAdapterError {
  if (isAntigravitySignInRequiredError(cause)) return antigravitySignInError(threadId, cause);
  return isRequestError(cause) && cause.code === -32602
    ? new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation,
        issue: cause.errorMessage.includes("not submitted")
          ? cause.errorMessage
          : `${cause.errorMessage} The message was not submitted.`,
        failureClass: "invalid-request",
        notSubmitted: true,
        cause,
      })
    : mapAcpToAdapterError(PROVIDER, threadId, "session/set_config_option", cause);
}

/** True for the adapter error built by `antigravitySignInError`. */
export function isAntigravitySignInAdapterError(error: unknown): boolean {
  return (
    Schema.is(ProviderAdapterProcessError)(error) &&
    error.detail === ANTIGRAVITY_SIGN_IN_INSTRUCTION
  );
}

/** Reports the sign-in state to the provider card when `error` is a sign-in failure. */
export function reportAntigravitySignIn(report: Effect.Effect<void>) {
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tapError((error) => (isAntigravitySignInAdapterError(error) ? report : Effect.void)),
    );
}

export function antigravitySignInError(threadId: ThreadId, cause: unknown) {
  return new ProviderAdapterProcessError({
    provider: PROVIDER,
    threadId,
    detail: ANTIGRAVITY_SIGN_IN_INSTRUCTION,
    failureClass: "auth-or-quota",
    cause,
  });
}

/**
 * A start failure. Sign-in (and an authenticate that never answers) is `auth-or-quota`, so no
 * revive or replay runs against a signed-out CLI; any failure while resuming is `session-dead`
 * (D5), never a silent new session.
 */
export function mapAntigravityStartError(input: {
  readonly threadId: ThreadId;
  readonly resuming: boolean;
  readonly cause: EffectAcpErrors.AcpError;
}): ProviderAdapterError {
  switch (classifyAntigravityStartFailure(input.cause)) {
    case "sign-in-required":
      return antigravitySignInError(input.threadId, input.cause);
    case "authenticate-timeout":
      return new ProviderAdapterProcessError({
        provider: PROVIDER,
        threadId: input.threadId,
        detail: ANTIGRAVITY_AUTHENTICATE_TIMEOUT_DETAIL,
        failureClass: "auth-or-quota",
        cause: input.cause,
      });
    case "unknown-session":
    case "other":
      if (input.resuming) {
        return new ProviderAdapterProcessError({
          provider: PROVIDER,
          threadId: input.threadId,
          detail: `${ANTIGRAVITY_RESUME_FAILED_DETAIL} (${input.cause.message})`,
          failureClass: "session-dead",
          cause: input.cause,
        });
      }
      return new ProviderAdapterProcessError({
        provider: PROVIDER,
        threadId: input.threadId,
        detail: input.cause.message,
        cause: input.cause,
      });
  }
}

/** A prompt failure; a sign-in error mid-session is `auth-or-quota`, not a dead session. */
export function mapAntigravityPromptError(
  threadId: ThreadId,
  cause: EffectAcpErrors.AcpError,
): ProviderAdapterError {
  return isAntigravitySignInRequiredError(cause)
    ? antigravitySignInError(threadId, cause)
    : mapAcpPromptToAdapterError(PROVIDER, threadId, "session/prompt", cause);
}
