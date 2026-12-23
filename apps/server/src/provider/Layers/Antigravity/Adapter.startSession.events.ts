/**
 * Maps the agy session update stream to bigbud runtime events (plan Phase 3, adapter
 * behaviour 1 and 5).
 *
 * - Tool calls get the raw ACP `name` and `title` copied into `data` (bigbud's parser drops the
 *   first and rewrites the second), then Antigravity normalisation.
 * - `update_steps` calls become plan updates and their tool rows are dropped.
 * - Subagent snapshots become `providerSubagentEvent`s, and root output after the prompt
 *   returned opens a provider-initiated turn (plan Phase 4); neither depends on a running turn.
 * - Other updates with no active turn are logged at debug level and counted, never published.
 * - After a resume, turn updates before the first bigbud prompt mean agy continued an
 *   interrupted turn by itself: it is cancelled once (upstream
 *   `cancelResumedSessionBeforeRestartContinuation`).
 *
 * No native event logging in v1: the optional seam has no logger.
 *
 * @module AntigravityAdapter.startSession.events
 */
import { Effect, Scope, Stream } from "effect";

import {
  makeAcpAssistantItemEvent,
  makeAcpContentDeltaEvent,
  makeAcpPlanUpdatedEvent,
  makeAcpToolCallEvent,
} from "../../acp/AcpCoreRuntimeEvents.ts";
import type { AcpParsedSessionEvent, AcpPlanUpdate } from "../../acp/AcpRuntimeModel.ts";
import { noteAcpSubagentReport } from "../../acp/AcpProviderTurns.ts";
import { handleAcpSubagentEvent } from "../../acp/AcpSubagents.adapter.ts";
import type { AcpToolCallState } from "../../acp/AcpRuntimeModel.toolCalls.ts";
import { normalizeAntigravityToolCall } from "../../acp/AntigravityProtocol.toolCalls.ts";
import {
  PROVIDER,
  type AntigravityRuntimeEventDeps,
  type AntigravitySessionContext,
} from "./Adapter.helpers.ts";

export interface AntigravitySessionEventDeps extends AntigravityRuntimeEventDeps {
  readonly nowIso: Effect.Effect<string>;
}

function rawToolCallFields(rawPayload: unknown): Record<string, string> {
  if (typeof rawPayload !== "object" || rawPayload === null) return {};
  const update = (rawPayload as { readonly update?: unknown }).update;
  if (typeof update !== "object" || update === null) return {};
  const fields: Record<string, string> = {};
  for (const key of ["name", "title"] as const) {
    const value = (update as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim().length > 0) fields[key] = value;
  }
  return fields;
}

/** The tool call with agy's raw `name`/`title` restored into `data`. */
export function withRawAntigravityToolFields(
  toolCall: AcpToolCallState,
  rawPayload: unknown,
): AcpToolCallState {
  const fields = rawToolCallFields(rawPayload);
  return Object.keys(fields).length === 0
    ? toolCall
    : { ...toolCall, data: { ...toolCall.data, ...fields } };
}

function emitPlan(
  deps: AntigravityRuntimeEventDeps,
  ctx: AntigravitySessionContext,
  payload: AcpPlanUpdate,
  rawPayload: unknown,
) {
  return Effect.gen(function* () {
    const fingerprint = `${ctx.activeTurnId ?? "no-turn"}:${JSON.stringify(payload)}`;
    if (ctx.lastPlanFingerprint === fingerprint) return;
    ctx.lastPlanFingerprint = fingerprint;
    yield* deps.offerRuntimeEvent(
      makeAcpPlanUpdatedEvent({
        stamp: yield* deps.makeEventStamp(),
        session: ctx,
        provider: PROVIDER,
        threadId: ctx.threadId,
        turnId: ctx.activeTurnId,
        payload,
        source: "acp.jsonrpc",
        method: "session/update",
        rawPayload,
      }),
    );
  });
}

/** Handles one parsed update; exported for tests. */
export function handleAntigravitySessionEvent(
  deps: AntigravitySessionEventDeps,
  ctx: AntigravitySessionContext,
  event: AcpParsedSessionEvent,
) {
  return Effect.gen(function* () {
    noteAcpSubagentReport(ctx, event);
    if (yield* handleAcpSubagentEvent({ ...deps, provider: PROVIDER }, ctx, event)) return;
    if (event._tag === "ModeChanged") {
      yield* deps.offerRuntimeEvent({
        ...(yield* deps.makeEventStamp()),
        provider: PROVIDER,
        sessionEpoch: ctx.sessionEpoch,
        threadId: ctx.threadId,
        type: "session.configured",
        payload: { config: { providerModeId: event.modeId } },
      });
      return;
    }
    if (ctx.activeTurnId === undefined) {
      ctx.idleUpdateCount += 1;
      yield* Effect.logDebug("Antigravity session update with no active turn; dropped", {
        threadId: ctx.threadId,
        tag: event._tag,
        idleUpdateCount: ctx.idleUpdateCount,
      });
      if (ctx.awaitingFirstPrompt && !ctx.resumedTurnCancelled) {
        ctx.resumedTurnCancelled = true;
        yield* Effect.logInfo("Antigravity continued a turn after resume; cancelling it", {
          threadId: ctx.threadId,
        });
        yield* Effect.ignore(ctx.acp.cancel);
      }
      return;
    }
    const stamp = yield* deps.makeEventStamp();
    const base = {
      stamp,
      session: ctx,
      provider: PROVIDER,
      threadId: ctx.threadId,
      turnId: ctx.activeTurnId,
    };
    switch (event._tag) {
      case "AssistantItemStarted":
      case "AssistantItemCompleted":
        yield* deps.offerRuntimeEvent(
          makeAcpAssistantItemEvent({
            ...base,
            itemId: event.itemId,
            lifecycle: event._tag === "AssistantItemStarted" ? "item.started" : "item.completed",
          }),
        );
        return;
      case "PlanUpdated":
        yield* emitPlan(deps, ctx, event.payload, event.rawPayload);
        return;
      case "ToolCallUpdated": {
        const toolCall = withRawAntigravityToolFields(event.toolCall, event.rawPayload);
        const steps = ctx.updateSteps(toolCall);
        if (steps._tag === "drop") return;
        if (steps._tag === "plan") {
          yield* emitPlan(deps, ctx, steps.plan, event.rawPayload);
          return;
        }
        yield* deps.offerRuntimeEvent(
          makeAcpToolCallEvent({
            ...base,
            toolCall: normalizeAntigravityToolCall(toolCall),
            rawPayload: event.rawPayload,
          }),
        );
        return;
      }
      case "ContentDelta":
        yield* deps.offerRuntimeEvent(
          makeAcpContentDeltaEvent({
            ...base,
            ...(event.itemId ? { itemId: event.itemId } : {}),
            text: event.text,
            rawPayload: event.rawPayload,
          }),
        );
        return;
    }
  });
}

export function forkAntigravityNotificationFiber(
  deps: AntigravitySessionEventDeps,
  ctx: AntigravitySessionContext,
  scope: Scope.Scope,
) {
  return Stream.runDrain(
    Stream.mapEffect(ctx.acp.getEvents(), (event) =>
      handleAntigravitySessionEvent(deps, ctx, event),
    ),
  ).pipe(Effect.forkIn(scope));
}
