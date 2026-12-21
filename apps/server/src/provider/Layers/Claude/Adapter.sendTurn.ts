import { WorkspaceTurn } from "../../../workspace-access/WorkspaceTurn.ts";
import { claudePermissionModeForTurn } from "./Provider.modes.ts";
import {
  armClaudeDestination,
  ClaudeDestinationRuntime,
  isIsolatedClaudeCursor,
} from "./Adapter.destination.ts";
import { type ProviderSendTurnInput, type ThreadId, TurnId } from "@bigbud/contracts";
import { resolveApiModelId } from "@bigbud/shared/model";
import { Deferred, Effect, Queue } from "effect";

import { canReadManagedProviderPaths } from "../../../attachments/providerAttachments.managed.ts";
import {
  ProviderAdapterRequestError,
  ProviderAdapterValidationError,
  type ProviderAdapterError,
} from "../../Errors.ts";
import type { ClaudeAdapterShape } from "../../Services/Claude/Adapter.ts";
import { pendingClaudeInteractionTurnRefusal } from "./Adapter.approval.lifecycle.ts";
import { rememberBoundedIdentity } from "./Adapter.dedup.ts";
import type { makeClaudeEventRuntime } from "./Adapter.events.ts";
import type { makeBuildUserMessageEffect } from "./Adapter.session.message.ts";
import { applyClaudeRuntimeTraits } from "./Adapter.session.traits.ts";
import { isLiveClaudeSession } from "./Adapter.sessionLookup.ts";
import type { StreamHandlers } from "./Adapter.stream.ts";
import { PROVIDER, type ClaudeSessionContext } from "./Adapter.types.ts";
import { toRequestError } from "./Adapter.utils.ts";
import { nextUUIDv4 } from "@bigbud/shared/Uuid";

interface SendTurnDeps {
  readonly sessions: ReadonlyMap<ThreadId, ClaudeSessionContext>;
  readonly requireSession: (
    threadId: ThreadId,
  ) => Effect.Effect<ClaudeSessionContext, ProviderAdapterError>;
  readonly buildUserMessage: ReturnType<typeof makeBuildUserMessageEffect>;
  readonly completeTurn: StreamHandlers["completeTurn"];
  readonly events: Pick<
    Effect.Success<ReturnType<typeof makeClaudeEventRuntime>>,
    "makeEventStamp" | "reserveTurnStart"
  >;
}

function refusal(issue: string) {
  return new ProviderAdapterValidationError({ provider: PROVIDER, operation: "sendTurn", issue });
}

function closedQueue(queue: string) {
  return new ProviderAdapterRequestError({
    provider: PROVIDER,
    method: "turn/start",
    detail: `The Claude ${queue} queue is closed. Restart the session before sending again.`,
    // Only the prompt queue is session-scoped. The event queue closes on adapter shutdown.
    ...(queue === "prompt" ? { failureClass: "session-dead" as const } : {}),
    notSubmitted: true,
  });
}

const configureTurn = Effect.fn("configureClaudeTurn")(function* (
  context: ClaudeSessionContext,
  input: ProviderSendTurnInput,
  checkAdmission: () => ProviderAdapterValidationError | undefined,
) {
  const stale = checkAdmission();
  if (stale) return yield* stale;
  const modelSelection =
    input.modelSelection?.provider === "claudeAgent" ? input.modelSelection : undefined;

  if (modelSelection?.model) {
    const apiModelId = resolveApiModelId(modelSelection);
    if (context.currentApiModelId !== apiModelId) {
      yield* Effect.tryPromise({
        try: () => context.query.setModel(apiModelId),
        catch: (cause) => toRequestError(input.threadId, "turn/setModel", cause),
      });
      context.currentApiModelId = apiModelId;
    }
    context.session = { ...context.session, model: modelSelection.model };
    const denied = checkAdmission();
    if (denied) return yield* denied;
  }

  if (modelSelection) {
    yield* applyClaudeRuntimeTraits({ context, modelSelection, threadId: input.threadId });
    const denied = checkAdmission();
    if (denied) return yield* denied;
  }

  const requestedPermissionMode = claudePermissionModeForTurn({
    selected: input.providerModeSelection?.mode,
    interactionMode: input.interactionMode,
    basePermissionMode: context.basePermissionMode,
  });
  if (requestedPermissionMode && context.effectivePermissionMode !== requestedPermissionMode) {
    context.effectivePermissionMode = undefined;
    const response = yield* Effect.tryPromise({
      try: () => context.query.setPermissionMode(requestedPermissionMode),
      catch: (cause) => toRequestError(input.threadId, "turn/setPermissionMode", cause),
    });
    context.effectivePermissionMode = response?.mode;
    if (!response?.mode) {
      return yield* refusal(
        "Claude did not confirm the permission mode. Update Claude Code before retrying. The prompt was not sent.",
      );
    }
    if (response.mode !== requestedPermissionMode) {
      return yield* refusal("Claude applied a different permission mode. The prompt was not sent.");
    }
  }

  return modelSelection?.model;
});

export function makeClaudeSendTurn(deps: SendTurnDeps): ClaudeAdapterShape["sendTurn"] {
  return Effect.fn("sendTurn")(function* (input: ProviderSendTurnInput) {
    const context = yield* deps.requireSession(input.threadId);
    const isolated = isIsolatedClaudeCursor(context.session.resumeCursor);
    const runtime = yield* ClaudeDestinationRuntime;
    const workspace = yield* WorkspaceTurn;
    if (!isolated && (runtime || workspace))
      return yield* refusal("An isolated Claude turn cannot use an ordinary session.");
    if (
      isolated &&
      (!runtime ||
        runtime.threadId !== input.threadId ||
        input.sessionEpoch !== context.sessionEpoch ||
        !input.input?.trim() ||
        input.attachments?.length ||
        input.interactionMode === "plan" ||
        (input.modelSelection &&
          (input.modelSelection.provider !== PROVIDER ||
            input.modelSelection.model !== context.session.model)))
    ) {
      return yield* refusal(
        "Isolated Claude accepts a text turn for the exact opted-in model and session only.",
      );
    }
    const checkAdmission = (allowSynthetic = false) => {
      if (
        deps.sessions.get(input.threadId) !== context ||
        !isLiveClaudeSession(context) ||
        (input.sessionEpoch !== undefined && input.sessionEpoch !== context.sessionEpoch)
      ) {
        return refusal("The session stopped or changed while preparing this message.");
      }
      if (context.preparingTurn?.cancelled) return refusal("Turn preparation was cancelled.");
      if (context.pendingApprovals.size > 0 || context.pendingUserInputs.size > 0) {
        return pendingClaudeInteractionTurnRefusal(context);
      }
      if (context.turnState && !(allowSynthetic && context.turnState.synthetic)) {
        return refusal(
          `Turn '${context.turnState.turnId}' is already active. Interrupt or wait for it to complete before starting another turn.`,
        );
      }
    };

    const acquire = Effect.suspend(() => {
      const denied = checkAdmission(true);
      if (denied) return Effect.fail(denied);
      if (context.preparingTurn) return Effect.fail(refusal("A turn is already being prepared."));
      context.preparingTurn = { cancelled: false };
      return Effect.succeed(Deferred.makeUnsafe<boolean>());
    });

    return yield* Effect.acquireUseRelease(
      acquire,
      (admitted) =>
        Effect.gen(function* () {
          const message = yield* deps.buildUserMessage(
            input,
            canReadManagedProviderPaths(context.session),
          );
          const denied = checkAdmission(true);
          if (denied) return yield* denied;
          // Only explicitly synthetic background work can be closed by a new prompt.
          if (context.turnState?.synthetic) yield* deps.completeTurn(context, "completed");

          const model = isolated
            ? context.session.model
            : yield* configureTurn(context, input, checkAdmission);
          const turnId = TurnId.make(yield* nextUUIDv4);
          const stamp = yield* deps.events.makeEventStamp();
          const stale = checkAdmission();
          if (stale) return yield* stale;
          const reserved = yield* deps.events.reserveTurnStart(
            {
              type: "turn.started",
              ...stamp,
              provider: PROVIDER,
              sessionEpoch: context.sessionEpoch,
              threadId: input.threadId,
              turnId,
              payload: model ? { model } : {},
              providerRefs: {},
            },
            admitted,
          );
          if (!reserved) return yield* closedQueue("event");

          // The event queue can backpressure. Recheck ownership after that wait, then do not
          // yield between offering to the unbounded prompt queue and committing the start.
          const lateRefusal = checkAdmission();
          if (lateRefusal) return yield* lateRefusal;
          if (
            isolated &&
            !armClaudeDestination(context, input, turnId, message, runtime, workspace)
          )
            return yield* refusal("Stale or invalid Claude turn admission.");
          if (!Queue.offerUnsafe(context.promptQueue, { type: "message", message })) {
            if (isolated) context.query.close();
            return yield* closedQueue("prompt");
          }
          if (message.uuid)
            rememberBoundedIdentity(context.queuedUserMessageIds, message.uuid, 500);
          context.turnState = {
            turnId,
            synthetic: false,
            startedAt: stamp.createdAt,
            items: [],
            assistantTextBlocks: new Map(),
            assistantTextBlockOrder: [],
            capturedProposedPlanKeys: new Set(),
            nextSyntheticAssistantBlockIndex: -1,
          };
          context.session = {
            ...context.session,
            status: "running",
            activeTurnId: turnId,
            updatedAt: stamp.createdAt,
          };
          Deferred.doneUnsafe(admitted, Effect.succeed(true));
          return {
            threadId: context.session.threadId,
            turnId,
            ...(context.session.resumeCursor !== undefined
              ? { resumeCursor: context.session.resumeCursor }
              : {}),
          };
        }),
      (admitted) =>
        Effect.sync(() => {
          context.preparingTurn = undefined;
          // A failed/interrupted preparation must not strand the event consumer or emit a start.
          Deferred.doneUnsafe(admitted, Effect.succeed(false));
        }),
    );
  });
}
