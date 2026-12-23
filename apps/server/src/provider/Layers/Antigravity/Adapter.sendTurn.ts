/**
 * Antigravity `sendTurn` (plan Phase 3, adapter behaviour 2, 6 and 7).
 *
 * Refuses while an interaction is pending (no steering), checks that the agent is alive, applies
 * the native mode and the catalog-checked model before the prompt, emits `turn.started` and
 * returns. The prompt itself settles in the background (`acp/AcpTurnSettlement.ts`), which
 * publishes exactly one of `turn.completed` or `turn.aborted`; a `refusal` is a failed turn.
 *
 * Structure follows `Layers/Devin/Adapter.sendTurn.ts`.
 *
 * @module AntigravityAdapter.sendTurn
 */
import { TurnId, type ProviderRuntimeEvent, type ThreadId } from "@bigbud/contracts";
import { Effect, type FileSystem, type Scope } from "effect";
import type { ContentBlock } from "effect-acp/schema";

import {
  canReadManagedProviderPaths,
  prepareManagedAttachmentContext,
} from "../../../attachments/providerAttachments.managed.ts";
import {
  ProviderAdapterRequestError,
  ProviderAdapterValidationError,
  type ProviderAdapterSessionNotFoundError,
} from "../../Errors.ts";
import { assertAcpAgentAliveBeforePrompt } from "../../acp/AcpAdapterSupport.ts";
import {
  beginAcpUserTurn,
  refuseAcpPendingInteractions,
  refuseBusyAcpUserTurn,
} from "../../acp/AcpProviderTurns.send.ts";
import type { AcpProviderTurnDeps } from "../../acp/AcpProviderTurns.ts";
import { dispatchAcpPrompt, type AcpTurnSettlementDeps } from "../../acp/AcpTurnSettlement.ts";
import { applyAntigravityModelSelection } from "../../acp/AntigravityAcpSupport.model.ts";
import type { AntigravityAdapterShape } from "../../Services/Antigravity/Adapter.ts";
import type { AntigravityProviderShape } from "../../Services/Antigravity/Provider.ts";
import {
  ANTIGRAVITY_REFUSAL_DETAIL,
  PROVIDER,
  applyAntigravityMode,
  isAntigravitySignInAdapterError,
  mapAntigravityModelSelectionError,
  mapAntigravityPromptError,
  reportAntigravitySignIn,
  type AntigravityEventStamp,
  type AntigravitySessionContext,
} from "./Adapter.helpers.ts";

export const ANTIGRAVITY_INTERRUPTED_ABORT_REASON =
  "Interrupted; Antigravity was stopped because it did not settle.";

export interface AntigravitySendTurnDeps {
  readonly fileSystem: FileSystem.FileSystem;
  readonly attachmentsDir: string;
  readonly nowIso: Effect.Effect<string>;
  readonly makeEventStamp: () => Effect.Effect<AntigravityEventStamp>;
  readonly offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.Effect<void>;
  readonly requireSession: (
    threadId: ThreadId,
  ) => Effect.Effect<AntigravitySessionContext, ProviderAdapterSessionNotFoundError>;
  /** Outlives the call: the prompt settles here after `sendTurn` has returned. */
  readonly turnScope: Scope.Scope;
  readonly provider: Pick<
    AntigravityProviderShape,
    "observeSessionConfigOptions" | "reportSignInRequired"
  >;
}

export function makeAntigravitySendTurnEffect(
  deps: AntigravitySendTurnDeps,
  input: Parameters<AntigravityAdapterShape["sendTurn"]>[0],
) {
  const turnDeps = { ...deps, provider: PROVIDER };
  return Effect.gen(function* () {
    const ctx = yield* deps.requireSession(input.threadId);
    const refusal = refuseAcpPendingInteractions(PROVIDER, ctx);
    if (refusal) return yield* refusal;
    // A turn agy started on its own ends when the user's turn starts (plan Phase 4 step 7).
    return yield* sendUserTurn(deps, turnDeps, ctx, input);
  });
}

function sendUserTurn(
  deps: AntigravitySendTurnDeps,
  turnDeps: AcpProviderTurnDeps,
  ctx: AntigravitySessionContext,
  input: Parameters<AntigravityAdapterShape["sendTurn"]>[0],
) {
  return Effect.gen(function* () {
    yield* refuseBusyAcpUserTurn(
      PROVIDER,
      ctx,
      "An Antigravity turn is already running; steering is not supported.",
    );

    ctx.interruptPending = false;
    const turnId = TurnId.make(crypto.randomUUID());
    const turnModelSelection =
      input.modelSelection?.provider === PROVIDER ? input.modelSelection : undefined;
    const prepared = yield* Effect.tryPromise({
      try: () =>
        prepareManagedAttachmentContext(
          input.input ?? "",
          input.attachments ?? [],
          deps.attachmentsDir,
          canReadManagedProviderPaths(ctx.session),
        ),
      catch: (cause) =>
        new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "session/prompt",
          detail: cause instanceof Error ? cause.message : "Failed to prepare attachments.",
          cause,
        }),
    });
    const promptParts: Array<ContentBlock> = [];
    if (prepared.text.trim()) promptParts.push({ type: "text", text: prepared.text.trim() });
    for (const { attachment, bytes } of prepared.attachments) {
      if (attachment.type !== "image") continue;
      promptParts.push({
        type: "image",
        data: bytes.toString("base64"),
        mimeType: attachment.mimeType,
      });
    }
    if (promptParts.length === 0) {
      return yield* new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation: "sendTurn",
        issue: "Turn requires non-empty text or attachments.",
      });
    }

    // An exit observed before dispatch means the turn never started (session-dead, recoverable).
    yield* assertAcpAgentAliveBeforePrompt(PROVIDER, input.threadId, ctx.acp);
    const mapSelection = (cause: import("effect-acp/errors").AcpError) =>
      mapAntigravityModelSelectionError(input.threadId, "sendTurn", cause);
    yield* applyAntigravityMode(ctx.acp, input.interactionMode, input.providerModeSelection).pipe(
      Effect.mapError(mapSelection),
    );
    const selection = yield* applyAntigravityModelSelection({
      runtime: ctx.acp,
      model: turnModelSelection?.model ?? ctx.session.model,
      modelOptions: turnModelSelection?.options,
      mapError: ({ cause }) => mapSelection(cause),
    }).pipe(reportAntigravitySignIn(deps.provider.reportSignInRequired));
    yield* deps.provider.observeSessionConfigOptions(yield* ctx.acp.getConfigOptions);

    // Model preparation and event publication can yield to an incoming callback.
    const lateRefusal = refuseAcpPendingInteractions(PROVIDER, ctx);
    if (lateRefusal) return yield* lateRefusal;
    ctx.awaitingFirstPrompt = false;
    ctx.lastPlanFingerprint = undefined;
    const promptSettled = yield* beginAcpUserTurn(turnDeps, ctx, turnId);
    const terminal = { sessionEpoch: ctx.sessionEpoch, provider: PROVIDER, turnId } as const;
    yield* deps.offerRuntimeEvent({
      type: "turn.started",
      ...(yield* deps.makeEventStamp()),
      ...terminal,
      threadId: input.threadId,
      payload: selection.model !== undefined ? { model: selection.model } : {},
    });

    const settlement: AcpTurnSettlementDeps = {
      provider: PROVIDER,
      nowIso: deps.nowIso,
      makeEventStamp: deps.makeEventStamp,
      offerRuntimeEvent: deps.offerRuntimeEvent,
      turnScope: deps.turnScope,
      mapPromptError: mapAntigravityPromptError,
      onPromptFailure: (error) =>
        isAntigravitySignInAdapterError(error) ? deps.provider.reportSignInRequired : Effect.void,
      refusalDetail: ANTIGRAVITY_REFUSAL_DETAIL,
      // Stop recycled the process after an unanswered cancel: the turn was aborted, not failed.
      interruptedAbortReason: ANTIGRAVITY_INTERRUPTED_ABORT_REASON,
    };
    yield* dispatchAcpPrompt(settlement, {
      ctx,
      turnId,
      promptParts,
      promptSettled,
      model: selection.model,
    });
    return { threadId: input.threadId, turnId, resumeCursor: ctx.session.resumeCursor };
  });
}
