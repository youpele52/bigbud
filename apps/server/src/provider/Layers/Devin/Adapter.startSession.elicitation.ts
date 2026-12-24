import type { ProviderUserInputAnswers } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import { ApprovalRequestId, RuntimeRequestId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Deferred, Effect, Schema } from "effect";

import { noteAcpOutOfTurnActivity, type AcpProviderTurnDeps } from "../../acp/AcpProviderTurns.ts";
import type { AcpSessionRuntimeShape } from "../../acp/AcpSessionRuntime.ts";
import { routeAcpRequest } from "../../acp/AcpSubagents.adapter.ts";
import { labelAcpSubagentQuestions } from "../../acp/AcpSubagents.events.ts";
import {
  DEVIN_ELICITATION_METHOD,
  devinElicitationResult,
  parseDevinElicitation,
} from "./Adapter.elicitation.logic.ts";
import type {
  DevinAdapterLiveOptions,
  DevinSessionContext,
  PendingUserInput,
} from "./Adapter.helpers.ts";
import { PROVIDER } from "./Adapter.helpers.ts";
import { logNative } from "./Adapter.startSession.events.ts";

interface DevinElicitationDeps extends AcpProviderTurnDeps {
  readonly acp: AcpSessionRuntimeShape;
  readonly threadId: ThreadId;
  readonly sessionEpoch: number;
  readonly pendingUserInputs: Map<ApprovalRequestId, PendingUserInput>;
  readonly nativeEventLogger: DevinAdapterLiveOptions["nativeEventLogger"] | undefined;
  /** The session context once `startSession` has built it. */
  readonly getContext: () => DevinSessionContext | undefined;
}

/** The turn a root question belongs to; one after the prompt returned opens the agent's own. */
const questionTurnId = Effect.fn("devinQuestionTurnId")(function* (
  deps: DevinElicitationDeps,
  child: boolean,
) {
  const ctx = deps.getContext();
  if (!child && ctx && ctx.activeTurnId === undefined && deps.acp.subagents?.isOutOfTurn())
    return yield* noteAcpOutOfTurnActivity(deps, ctx);
  return ctx?.activeTurnId;
});

/**
 * Routes Devin's `ask_user_question` form elicitation through bigbud's native question flow.
 * Unsupported modes (URL) decline so Devin falls back to asking in text instead of hanging.
 * A subagent's question is shown under its name; one for an unknown session is cancelled.
 */
export function registerDevinElicitationHandler(deps: DevinElicitationDeps) {
  return deps.acp.handleExtRequest(DEVIN_ELICITATION_METHOD, Schema.Unknown, (params) =>
    Effect.gen(function* () {
      yield* logNative(deps, deps.threadId, DEVIN_ELICITATION_METHOD, params);
      const route = yield* routeAcpRequest(deps.acp, params);
      if (route._tag === "Unknown") return { action: "cancel" } as const;
      const form = parseDevinElicitation(params);
      if (!form) return { action: "decline" } as const;
      const child = route._tag === "Child" ? route.subagent : undefined;
      const turnId = yield* questionTurnId(deps, child !== undefined);
      const requestId = ApprovalRequestId.make(crypto.randomUUID());
      const runtimeRequestId = RuntimeRequestId.make(requestId);
      const answers = yield* Deferred.make<ProviderUserInputAnswers>();
      deps.pendingUserInputs.set(requestId, { answers });
      return yield* Effect.gen(function* () {
        yield* deps.offerRuntimeEvent({
          type: "user-input.requested",
          ...(yield* deps.makeEventStamp()),
          sessionEpoch: deps.sessionEpoch,
          provider: PROVIDER,
          threadId: deps.threadId,
          turnId,
          requestId: runtimeRequestId,
          payload: { questions: [...labelAcpSubagentQuestions(child, form.questions)] },
          raw: { source: "acp.jsonrpc", method: DEVIN_ELICITATION_METHOD, payload: params },
        });
        const resolved = yield* Deferred.await(answers);
        deps.pendingUserInputs.delete(requestId);
        yield* deps.offerRuntimeEvent({
          type: "user-input.resolved",
          ...(yield* deps.makeEventStamp()),
          sessionEpoch: deps.sessionEpoch,
          provider: PROVIDER,
          threadId: deps.threadId,
          turnId: deps.getContext()?.activeTurnId,
          requestId: runtimeRequestId,
          requestGeneration: requestId,
          payload: { answers: resolved },
        });
        return devinElicitationResult(form, resolved);
      }).pipe(Effect.ensuring(Effect.sync(() => deps.pendingUserInputs.delete(requestId))));
    }),
  );
}
