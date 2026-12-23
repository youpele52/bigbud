/**
 * Adapter-side ACP subagent handling shared by Devin and Antigravity (plan Phase 4, steps 3–5
 * and 7): child snapshots become `providerSubagentEvent`s, root output after the prompt opens a
 * provider-initiated turn, requests are routed by their `sessionId`, and Stop reports children
 * it could not cancel.
 *
 * @module AcpSubagents.adapter
 */
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { Effect } from "effect";

import type { ProviderThreadSubagentRef } from "../Services/ProviderAdapter.ts";
import {
  closeAcpProviderTurn,
  isAcpProviderTurnActive,
  noteAcpOutOfTurnActivity,
  type AcpProviderTurnContext,
  type AcpProviderTurnDeps,
} from "./AcpProviderTurns.ts";
import { isAcpSuppressedRootOutput } from "./AcpProviderTurns.suppressed.ts";
import type { AcpParsedSessionEvent } from "./AcpRuntimeModel.ts";
import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";
import type { AcpAgentTurnCompletedEvent } from "./AcpSessionRuntime.subagents.ts";
import { acpSubagentLabel, makeAcpSubagentEvent } from "./AcpSubagents.events.ts";
import type { AcpSessionRoute, AcpSubagentSnapshot } from "./AcpSubagents.ts";

const ROOT_ROUTE: AcpSessionRoute = { _tag: "Root" };

/**
 * Handles the subagent-only parsed events. Returns `false` for every other event, which the
 * adapter maps as before.
 */
export const handleAcpSubagentEvent = Effect.fn("handleAcpSubagentEvent")(function* (
  deps: AcpProviderTurnDeps,
  ctx: AcpProviderTurnContext,
  event: AcpParsedSessionEvent,
) {
  if (isAcpSuppressedRootOutput(ctx, event)) {
    yield* Effect.logDebug("ACP root output after Stop, outside a turn; dropped", {
      provider: deps.provider,
      threadId: ctx.threadId,
      tag: event._tag,
    });
    return true;
  }
  switch (event._tag) {
    case "OutOfTurnActivity":
      yield* noteAcpOutOfTurnActivity(deps, ctx);
      return true;
    case "AgentTurnCompleted": {
      const { state = "completed" } = event as AcpAgentTurnCompletedEvent;
      // Forked: closing waits for this consumer to drain the reply segment's completion.
      if (isAcpProviderTurnActive(ctx))
        yield* closeAcpProviderTurn(deps, ctx, state).pipe(Effect.forkIn(ctx.scope));
      return true;
    }
    case "SubagentUpdated":
      yield* deps.offerRuntimeEvent(
        makeAcpSubagentEvent({
          stamp: yield* deps.makeEventStamp(),
          provider: deps.provider,
          threadId: ctx.threadId,
          sessionEpoch: ctx.sessionEpoch,
          turnId: ctx.activeTurnId,
          subagent: event.subagent,
          rawPayload: event.rawPayload,
        }),
      );
      return true;
    default:
      return false;
  }
});

/** The `sessionId` an agent-to-client request names, when it names one. */
export function readAcpRequestSessionId(params: unknown): string | undefined {
  if (typeof params !== "object" || params === null || !("sessionId" in params)) return;
  return typeof params.sessionId === "string" ? params.sessionId : undefined;
}

/**
 * Owner of a permission or elicitation request: the root (as before), a known child (shown in
 * the parent thread under the subagent's name), or an unknown session (rejected).
 */
export function routeAcpRequest(
  acp: Pick<AcpSessionRuntimeShape, "subagents">,
  params: unknown,
): Effect.Effect<AcpSessionRoute> {
  return acp.subagents?.route(readAcpRequestSessionId(params)) ?? Effect.succeed(ROOT_ROUTE);
}

/** Child revisions already reported per session, so Stop and its sweep warn once. */
const reportedUnconfirmed = new WeakMap<object, Map<string, number>>();

/** One `runtime.warning` naming the subagents Stop could not confirm (each state once). */
export const reportUnconfirmedAcpSubagents = Effect.fn("reportUnconfirmedAcpSubagents")(function* (
  deps: Pick<AcpProviderTurnDeps, "provider" | "makeEventStamp" | "offerRuntimeEvent">,
  session: { readonly threadId: ThreadId; readonly sessionEpoch: number },
  children: ReadonlyArray<AcpSubagentSnapshot>,
) {
  const reported = reportedUnconfirmed.get(session) ?? new Map<string, number>();
  reportedUnconfirmed.set(session, reported);
  const unconfirmed = children.filter((child) => reported.get(child.sessionId) !== child.revision);
  if (unconfirmed.length === 0) return;
  for (const child of unconfirmed) reported.set(child.sessionId, child.revision);
  const names = unconfirmed.map(acpSubagentLabel).join(", ");
  yield* deps.offerRuntimeEvent({
    type: "runtime.warning",
    ...(yield* deps.makeEventStamp()),
    sessionEpoch: session.sessionEpoch,
    provider: deps.provider,
    threadId: session.threadId,
    payload: {
      message: `Stop could not be confirmed for ${unconfirmed.length === 1 ? "a subagent" : `${unconfirmed.length} subagents`}: ${names}.`,
      detail: { subagentSessionIds: unconfirmed.map((child) => child.sessionId) },
    },
  });
});

/**
 * The adapter's `stopThreadSubagents`: cancels the listed children that are still live (their
 * native IDs are child session IDs) and reports those it could not cancel. Runs after an idle
 * Stop too, when no turn interrupt reached the agent.
 */
export const stopAcpThreadSubagents = Effect.fn("stopAcpThreadSubagents")(function* (
  deps: Pick<AcpProviderTurnDeps, "provider" | "makeEventStamp" | "offerRuntimeEvent">,
  ctx: {
    readonly threadId: ThreadId;
    readonly sessionEpoch: number;
    readonly acp: Pick<AcpSessionRuntimeShape, "subagents">;
  },
  subagents: ReadonlyArray<ProviderThreadSubagentRef>,
) {
  const runtime = ctx.acp.subagents;
  if (!runtime?.enabled || subagents.length === 0) return;
  const { unconfirmed } = yield* runtime.cancelLive(subagents.map((ref) => ref.nativeId));
  yield* reportUnconfirmedAcpSubagents(deps, ctx, unconfirmed);
});
