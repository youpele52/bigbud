import { acpAutoApproval } from "../../acp/acpLiveModes.ts";
import { TurnId, type ProviderRuntimeEvent, type ThreadId } from "@bigbud/contracts";
import { Effect, type FileSystem, type Scope } from "effect";
import type { ContentBlock } from "effect-acp/schema";
import {
  canReadManagedProviderPaths,
  prepareManagedAttachmentContext,
} from "../../../attachments/providerAttachments.managed.ts";

import {
  ProviderAdapterRequestError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../../Errors.ts";
import {
  assertAcpAgentAliveBeforePrompt,
  mapAcpPromptToAdapterError,
} from "../../acp/AcpAdapterSupport.ts";
import {
  beginAcpUserTurn,
  refuseAcpPendingInteractions,
  refuseBusyAcpUserTurn,
} from "../../acp/AcpProviderTurns.send.ts";
import type { AcpProviderTurnDeps } from "../../acp/AcpProviderTurns.ts";
import {
  abortUndispatchedAcpTurn,
  dispatchAcpPrompt,
  type AcpTurnSettlementDeps,
} from "../../acp/AcpTurnSettlement.ts";
import { type CursorAdapterShape } from "../../Services/Cursor/Adapter.ts";
import {
  type CursorEventStamp,
  type CursorSessionContext,
  mapAcpToAdapterError,
  PROVIDER,
  applyRequestedSessionConfiguration,
  resolveCursorAcpBaseModelId,
} from "./Adapter.helpers.ts";

interface SendTurnDeps {
  readonly fileSystem: FileSystem.FileSystem;
  readonly attachmentsDir: string;
  readonly nowIso: Effect.Effect<string>;
  readonly makeEventStamp: () => Effect.Effect<CursorEventStamp>;
  readonly offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.Effect<void>;
  readonly requireSession: (
    threadId: ThreadId,
  ) => Effect.Effect<CursorSessionContext, ProviderAdapterSessionNotFoundError>;
  /** Outlives the call: the prompt settles here after `sendTurn` has returned. */
  readonly turnScope: Scope.Scope;
}

export function makeSendTurnEffect(
  deps: SendTurnDeps,
  input: Parameters<CursorAdapterShape["sendTurn"]>[0],
) {
  const turnDeps = { ...deps, provider: PROVIDER };
  return Effect.flatMap(deps.requireSession(input.threadId), (ctx) => {
    // Refused before anything changes: the turn waiting for the answer stays open.
    const refusal = refuseAcpPendingInteractions(PROVIDER, ctx);
    // A turn Grok started on its own ends when the user's turn starts.
    return refusal ? Effect.fail(refusal) : sendUserTurn(deps, turnDeps, ctx, input);
  });
}

function sendUserTurn(
  deps: SendTurnDeps,
  turnDeps: AcpProviderTurnDeps,
  ctx: CursorSessionContext,
  input: Parameters<CursorAdapterShape["sendTurn"]>[0],
) {
  return Effect.gen(function* () {
    // `sendTurn` returns while the prompt runs, so a second call must not start another prompt.
    yield* refuseBusyAcpUserTurn(
      PROVIDER,
      ctx,
      "A Cursor turn is already running; steering is not supported.",
    );
    ctx.interruptPending = false;
    const turnId = TurnId.make(crypto.randomUUID());
    const turnModelSelection =
      input.modelSelection?.provider === "cursor" ? input.modelSelection : undefined;
    const model = turnModelSelection?.model ?? ctx.session.model;
    const resolvedModel = resolveCursorAcpBaseModelId(model);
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

    ctx.autoApprove = acpAutoApproval({
      runtimeMode: ctx.session.runtimeMode,
      providerModeSelection: input.providerModeSelection,
    });
    yield* applyRequestedSessionConfiguration({
      runtime: ctx.acp,
      runtimeMode: ctx.session.runtimeMode,
      interactionMode: input.interactionMode,
      providerModeSelection: input.providerModeSelection,
      host: ctx.host,
      modelSelection:
        model === undefined
          ? undefined
          : {
              model,
              options: turnModelSelection?.options,
            },
      mapError: ({ cause, method }) =>
        mapAcpToAdapterError(PROVIDER, input.threadId, method, cause),
    });

    const promptParts: Array<ContentBlock> = [];
    if (prepared.text.trim()) {
      promptParts.push({ type: "text", text: prepared.text.trim() });
    }
    if (prepared.attachments.length > 0) {
      for (const { attachment, bytes } of prepared.attachments) {
        if (attachment.type !== "image") continue;
        promptParts.push({
          type: "image",
          data: bytes.toString("base64"),
          mimeType: attachment.mimeType,
        });
      }
    }

    if (promptParts.length === 0) {
      return yield* new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation: "sendTurn",
        issue: "Turn requires non-empty text or attachments.",
      });
    }

    const pendingRefusal = () => refuseAcpPendingInteractions(PROVIDER, ctx);
    const refusal = pendingRefusal();
    if (refusal) return yield* refusal;
    // An exit observed before dispatch means the turn never started (session-dead, recoverable).
    yield* assertAcpAgentAliveBeforePrompt(PROVIDER, input.threadId, ctx.acp);
    ctx.lastPlanFingerprint = undefined;
    const promptSettled = yield* beginAcpUserTurn(turnDeps, ctx, turnId);
    // Refusal stays a completed turn and a failure after Stop stays a failure, as before.
    const settlement: AcpTurnSettlementDeps = {
      provider: PROVIDER,
      nowIso: deps.nowIso,
      makeEventStamp: deps.makeEventStamp,
      offerRuntimeEvent: deps.offerRuntimeEvent,
      turnScope: deps.turnScope,
      mapPromptError: (threadId, error) =>
        mapAcpPromptToAdapterError(PROVIDER, threadId, "session/prompt", error),
    };

    yield* deps.offerRuntimeEvent({
      type: "turn.started",
      ...(yield* deps.makeEventStamp()),
      sessionEpoch: ctx.sessionEpoch,
      provider: PROVIDER,
      threadId: input.threadId,
      turnId,
      payload: { model: resolvedModel },
    });

    // Attachment/model preparation and event publication can yield to an incoming callback.
    const lateRefusal = pendingRefusal();
    if (lateRefusal) {
      yield* abortUndispatchedAcpTurn(settlement, {
        ctx,
        turnId,
        promptSettled,
        reason: "Pending interaction before prompt dispatch",
      });
      return yield* lateRefusal;
    }
    yield* dispatchAcpPrompt(settlement, {
      ctx,
      turnId,
      promptParts,
      promptSettled,
      model: resolvedModel,
    });
    return { threadId: input.threadId, turnId, resumeCursor: ctx.session.resumeCursor };
  });
}
