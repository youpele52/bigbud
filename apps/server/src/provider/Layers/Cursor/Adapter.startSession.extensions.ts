import type { ProviderRuntimeEvent } from "@bigbud/contracts/orchestration/providerRuntime.events.ts";
import type { ProviderUserInputAnswers } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { UserInputQuestion } from "@bigbud/contracts/orchestration/providerRuntime.payloads.ts";
import { ApprovalRequestId, RuntimeRequestId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { ThreadId, TurnId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Deferred, Effect, Schema } from "effect";
import type * as EffectAcpErrors from "effect-acp/errors";

import type { AcpSessionRuntimeShape } from "../../acp/AcpSessionRuntime.ts";
import { routeAcpRequest } from "../../acp/AcpSubagents.adapter.ts";
import { labelAcpSubagentQuestions } from "../../acp/AcpSubagents.events.ts";
import {
  applyGrokSessionNotification,
  GROK_SESSION_NOTIFICATION_METHOD,
} from "../../acp/GrokBuildAcpExtension.subagents.ts";
import {
  buildCursorAskQuestionResponse,
  buildCursorCreatePlanAcceptedResponse,
  CursorAskQuestionRequest,
  CursorCreatePlanRequest,
  CursorUpdateTodosRequest,
  extractAskQuestions,
  extractPlanMarkdown,
  extractTodosAsPlan,
} from "../../acp/CursorAcpExtension.ts";
import {
  buildGrokAskUserQuestionResponse,
  extractGrokAskQuestions,
  GROK_ASK_USER_QUESTION_METHOD,
  grokAskUserQuestionDeclinedResponse,
  GrokAskUserQuestionRequest,
} from "../../acp/GrokBuildAcpExtension.ts";
import {
  type CursorEventStamp,
  type CursorUserInputResolution,
  type CursorAdapterLiveOptions,
  type CursorSessionContext,
  type PendingUserInput,
} from "./Adapter.helpers.ts";
import { emitPlanUpdate, logNative } from "./Adapter.startSession.events.ts";
import { PROVIDER } from "./Provider.shared.ts";

interface CursorExtensionRegistrationDeps {
  readonly acp: AcpSessionRuntimeShape;
  readonly nativeEventLogger: CursorAdapterLiveOptions["nativeEventLogger"] | undefined;
  readonly pendingUserInputs: Map<ApprovalRequestId, PendingUserInput>;
  readonly sessionEpoch: number;
  readonly threadId: ThreadId;
  readonly getSessionContext: () => CursorSessionContext | undefined;
  readonly makeEventStamp: () => Effect.Effect<CursorEventStamp>;
  readonly offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.Effect<void>;
}

function activeTurnId(deps: CursorExtensionRegistrationDeps): TurnId | undefined {
  return deps.getSessionContext()?.activeTurnId;
}

function emptyAnswers(): ProviderUserInputAnswers {
  return {};
}

/**
 * Shows provider questions in bigbud and waits for the user's resolution. `method` and
 * `payload` only label the raw event.
 */
function awaitUserInput(
  deps: CursorExtensionRegistrationDeps,
  method: string,
  payload: unknown,
  questions: ReadonlyArray<UserInputQuestion>,
): Effect.Effect<CursorUserInputResolution> {
  return Effect.gen(function* () {
    yield* logNative(deps, deps.threadId, method, payload);
    const requestId = ApprovalRequestId.make(crypto.randomUUID());
    const runtimeRequestId = RuntimeRequestId.make(requestId);
    const resolution = yield* Deferred.make<CursorUserInputResolution>();
    deps.pendingUserInputs.set(requestId, { resolution });

    return yield* Effect.gen(function* () {
      yield* deps.offerRuntimeEvent({
        type: "user-input.requested",
        ...(yield* deps.makeEventStamp()),
        sessionEpoch: deps.sessionEpoch,
        provider: PROVIDER,
        threadId: deps.threadId,
        turnId: activeTurnId(deps),
        requestId: runtimeRequestId,
        payload: { questions },
        raw: { source: "acp.cursor.extension", method, payload },
      });

      const resolved = yield* Deferred.await(resolution);
      const answers = resolved.outcome === "answered" ? resolved.answers : emptyAnswers();
      deps.pendingUserInputs.delete(requestId);
      yield* deps.offerRuntimeEvent({
        type: "user-input.resolved",
        ...(yield* deps.makeEventStamp()),
        sessionEpoch: deps.sessionEpoch,
        provider: PROVIDER,
        threadId: deps.threadId,
        turnId: activeTurnId(deps),
        requestId: runtimeRequestId,
        requestGeneration: requestId,
        payload: { answers },
      });
      return resolved;
    }).pipe(Effect.ensuring(Effect.sync(() => deps.pendingUserInputs.delete(requestId))));
  });
}

function registerAskQuestionHandler(deps: CursorExtensionRegistrationDeps) {
  return deps.acp.handleExtRequest("cursor/ask_question", CursorAskQuestionRequest, (params) =>
    awaitUserInput(deps, "cursor/ask_question", params, extractAskQuestions(params)).pipe(
      Effect.map((resolution) => buildCursorAskQuestionResponse({ request: params, resolution })),
    ),
  );
}

/** Grok Build 2.x asks through `_x.ai/ask_user_question`; the legacy CLI never sends it. */
function registerGrokAskUserQuestionHandler(deps: CursorExtensionRegistrationDeps) {
  return deps.acp.handleExtRequest(
    GROK_ASK_USER_QUESTION_METHOD,
    GrokAskUserQuestionRequest,
    (params) => {
      const questions = extractGrokAskQuestions(params);
      // Nothing to show would leave Grok waiting until the turn is interrupted.
      if (questions.length === 0) {
        return logNative(deps, deps.threadId, GROK_ASK_USER_QUESTION_METHOD, params).pipe(
          Effect.as(grokAskUserQuestionDeclinedResponse()),
        );
      }
      // A child's question is shown in the parent thread; an unknown session's is refused.
      return routeAcpRequest(deps.acp, params).pipe(
        Effect.flatMap((route) =>
          route._tag === "Unknown"
            ? Effect.succeed({ outcome: "cancelled" as const })
            : awaitUserInput(
                deps,
                GROK_ASK_USER_QUESTION_METHOD,
                params,
                labelAcpSubagentQuestions(
                  route._tag === "Child" ? route.subagent : undefined,
                  questions,
                ),
              ).pipe(
                Effect.map((resolution) =>
                  buildGrokAskUserQuestionResponse({ request: params, resolution }),
                ),
              ),
        ),
      );
    },
  );
}

/** Grok Build's subagent lifecycle and turn-end frames; only the Grok host opts in. */
function registerGrokSessionNotificationHandler(deps: CursorExtensionRegistrationDeps) {
  if (!deps.acp.subagents?.enabled) return Effect.void;
  return deps.acp.handleExtNotification(
    GROK_SESSION_NOTIFICATION_METHOD,
    Schema.Unknown,
    (params) =>
      logNative(deps, deps.threadId, GROK_SESSION_NOTIFICATION_METHOD, params).pipe(
        Effect.andThen(applyGrokSessionNotification(deps.acp, params)),
      ),
  );
}

function registerCreatePlanHandler(deps: CursorExtensionRegistrationDeps) {
  return deps.acp.handleExtRequest("cursor/create_plan", CursorCreatePlanRequest, (params) =>
    Effect.gen(function* () {
      yield* logNative(deps, deps.threadId, "cursor/create_plan", params);
      yield* deps.offerRuntimeEvent({
        type: "turn.proposed.completed",
        ...(yield* deps.makeEventStamp()),
        sessionEpoch: deps.sessionEpoch,
        provider: PROVIDER,
        threadId: deps.threadId,
        turnId: activeTurnId(deps),
        payload: { planMarkdown: extractPlanMarkdown(params) },
        raw: {
          source: "acp.cursor.extension",
          method: "cursor/create_plan",
          payload: params,
        },
      });
      return buildCursorCreatePlanAcceptedResponse();
    }),
  );
}

function registerUpdateTodosHandler(deps: CursorExtensionRegistrationDeps) {
  return deps.acp.handleExtNotification("cursor/update_todos", CursorUpdateTodosRequest, (params) =>
    Effect.gen(function* () {
      yield* logNative(deps, deps.threadId, "cursor/update_todos", params);
      const context = deps.getSessionContext();
      if (context) {
        yield* emitPlanUpdate(
          deps,
          context,
          extractTodosAsPlan(params),
          params,
          "acp.cursor.extension",
          "cursor/update_todos",
        );
      }
    }),
  );
}

export function registerCursorExtensionHandlers(
  deps: CursorExtensionRegistrationDeps,
): Effect.Effect<void, EffectAcpErrors.AcpError> {
  return Effect.gen(function* () {
    yield* registerAskQuestionHandler(deps);
    yield* registerGrokAskUserQuestionHandler(deps);
    yield* registerGrokSessionNotificationHandler(deps);
    yield* registerCreatePlanHandler(deps);
    yield* registerUpdateTodosHandler(deps);
  });
}
