/**
 * Antigravity's own questions (`ask_question`), which agy 1.6.1 sends as `elicitation/create`
 * form requests (qualification G6 follow-up). Questions are never answered automatically, in
 * any access mode; one that arrives with no active turn is cancelled.
 *
 * Structure follows `Layers/Devin/Adapter.startSession.elicitation.ts`.
 *
 * @module AntigravityAdapter.questions
 */
import type { ProviderUserInputAnswers } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { UserInputQuestion } from "@bigbud/contracts/orchestration/providerRuntime.payloads.ts";
import { ApprovalRequestId, RuntimeRequestId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { ThreadId, TurnId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Deferred, Effect } from "effect";

import type { AcpExtRequestHandler } from "../../acp/AcpSessionRuntime.ts";
import type { PendingUserInput } from "../../acp/acpPendingRequests.ts";
import {
  ANTIGRAVITY_ELICITATION_CANCEL,
  ANTIGRAVITY_ELICITATION_METHOD,
  antigravityElicitationResponse,
  parseAntigravityElicitation,
} from "../../acp/AntigravityProtocol.questions.ts";
import { PROVIDER, type AntigravityRuntimeEventDeps } from "./Adapter.helpers.ts";

export interface AntigravityQuestionDeps extends AntigravityRuntimeEventDeps {
  readonly threadId: ThreadId;
  readonly sessionEpoch: number;
  readonly pendingUserInputs: Map<ApprovalRequestId, PendingUserInput>;
  /** Undefined while no bigbud turn is running (including before the session is ready). */
  readonly getActiveTurnId: () => TurnId | undefined;
}

/** Opens a bigbud user-input request and waits for the user's answers (settled on stop). */
export function askAntigravityUser(
  deps: AntigravityQuestionDeps,
  input: {
    readonly turnId: TurnId;
    readonly questions: ReadonlyArray<UserInputQuestion>;
    readonly method: string;
    readonly payload: unknown;
  },
): Effect.Effect<ProviderUserInputAnswers> {
  return Effect.gen(function* () {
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
        turnId: input.turnId,
        requestId: runtimeRequestId,
        payload: { questions: [...input.questions] },
        raw: { source: "acp.jsonrpc", method: input.method, payload: input.payload },
      });
      const resolved = yield* Deferred.await(answers);
      deps.pendingUserInputs.delete(requestId);
      yield* deps.offerRuntimeEvent({
        type: "user-input.resolved",
        ...(yield* deps.makeEventStamp()),
        sessionEpoch: deps.sessionEpoch,
        provider: PROVIDER,
        threadId: deps.threadId,
        turnId: input.turnId,
        requestId: runtimeRequestId,
        requestGeneration: requestId,
        payload: { answers: resolved },
      });
      return resolved;
    }).pipe(Effect.ensuring(Effect.sync(() => deps.pendingUserInputs.delete(requestId))));
  });
}

/** The `elicitation/create` handler passed to the runtime as `onElicitation`. */
export function makeAntigravityElicitationHandler(
  deps: AntigravityQuestionDeps,
): AcpExtRequestHandler {
  return (params) =>
    Effect.gen(function* () {
      const turnId = deps.getActiveTurnId();
      if (turnId === undefined) {
        yield* Effect.logInfo("Antigravity question arrived with no active turn; cancelled", {
          threadId: deps.threadId,
        });
        return ANTIGRAVITY_ELICITATION_CANCEL;
      }
      const form = parseAntigravityElicitation(params);
      // An unrecognised form (or URL mode) is cancelled rather than left hanging.
      if (!form) return ANTIGRAVITY_ELICITATION_CANCEL;
      const answers = yield* askAntigravityUser(deps, {
        turnId,
        questions: form.questions,
        method: ANTIGRAVITY_ELICITATION_METHOD,
        payload: params,
      });
      return antigravityElicitationResponse(form, answers);
    });
}
