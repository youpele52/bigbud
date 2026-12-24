/**
 * Antigravity's own questions (`ask_question`), which agy 1.6.1 sends as `elicitation/create`
 * form requests (qualification G6 follow-up). Questions are never answered automatically, in
 * any access mode; one that arrives with no active turn is cancelled.
 *
 * Requests are routed by their `sessionId` (plan Phase 4, step 4): a known subagent's request is
 * shown in the parent thread under its name, even while no turn runs; one for an unknown session
 * is cancelled; a root request after the prompt returned opens a provider-initiated turn.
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
import { labelAcpSubagentQuestions } from "../../acp/AcpSubagents.events.ts";
import type { AcpSessionRoute, AcpSubagentSnapshot } from "../../acp/AcpSubagents.ts";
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
  /** Owner of a request's `sessionId`; absent means the root, as before subagents. */
  readonly routeRequest?: (params: unknown) => Effect.Effect<AcpSessionRoute>;
  /** Opens a turn for root work agy does on its own; `undefined` when it is not that. */
  readonly openProviderTurn?: () => Effect.Effect<TurnId | undefined>;
}

export type AntigravityRequestTarget =
  | { readonly _tag: "Cancel"; readonly reason: "unknown session" | "no active turn" }
  | {
      readonly _tag: "Open";
      readonly turnId: TurnId | undefined;
      readonly subagent?: AcpSubagentSnapshot;
    };

/** Where an agy request belongs: a subagent (any time), the running turn, or nowhere. */
export const resolveAntigravityRequest = Effect.fn("resolveAntigravityRequest")(function* (
  deps: AntigravityQuestionDeps,
  params: unknown,
) {
  const route: AcpSessionRoute = deps.routeRequest
    ? yield* deps.routeRequest(params)
    : { _tag: "Root" };
  if (route._tag === "Unknown")
    return { _tag: "Cancel", reason: "unknown session" } satisfies AntigravityRequestTarget;
  const active = deps.getActiveTurnId();
  if (route._tag === "Child")
    return {
      _tag: "Open",
      turnId: active,
      subagent: route.subagent,
    } satisfies AntigravityRequestTarget;
  const turnId = active ?? (deps.openProviderTurn ? yield* deps.openProviderTurn() : undefined);
  return turnId === undefined
    ? ({ _tag: "Cancel", reason: "no active turn" } satisfies AntigravityRequestTarget)
    : ({ _tag: "Open", turnId } satisfies AntigravityRequestTarget);
});

/** Opens a bigbud user-input request and waits for the user's answers (settled on stop). */
export function askAntigravityUser(
  deps: AntigravityQuestionDeps,
  input: {
    readonly turnId: TurnId | undefined;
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
      const target = yield* resolveAntigravityRequest(deps, params);
      if (target._tag === "Cancel") {
        yield* Effect.logInfo(`Antigravity question with ${target.reason}; cancelled`, {
          threadId: deps.threadId,
        });
        return ANTIGRAVITY_ELICITATION_CANCEL;
      }
      const form = parseAntigravityElicitation(params);
      // An unrecognised form (or URL mode) is cancelled rather than left hanging.
      if (!form) return ANTIGRAVITY_ELICITATION_CANCEL;
      const answers = yield* askAntigravityUser(deps, {
        turnId: target.turnId,
        questions: labelAcpSubagentQuestions(target.subagent, form.questions),
        method: ANTIGRAVITY_ELICITATION_METHOD,
        payload: params,
      });
      return antigravityElicitationResponse(form, answers);
    });
}
