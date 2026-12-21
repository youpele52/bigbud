/**
 * CopilotAdapter.mapEvent — SDK SessionEvent → ProviderRuntimeEvent mapping.
 *
 * Extracted from the main adapter module to keep `mapEvent` independently
 * testable without instantiating the full adapter factory.
 *
 * @module CopilotAdapter.mapEvent
 */
import { type EventId, type ProviderRuntimeEvent, TurnId } from "@bigbud/contracts";
import { type SessionEvent } from "@github/copilot-sdk";
import { Effect } from "effect";

import {
  buildBigbudPlanTrackingFingerprint,
  isBigbudPlanTrackingToolName,
  normalizeBigbudPlanTrackingPayload,
} from "../../../orchestration-tools/threadPlanTrackingTool.shared.ts";
import { type ActiveCopilotSession, eventBase, normalizeUsage } from "./Adapter.types.ts";
import { makeTokenUsageAccounting } from "../ProviderUsageAccounting.ts";
import { mapCopilotSubagentEvent } from "./Adapter.mapEvent.subagents.ts";

/** Dependencies threaded into mapEvent as plain values. */
export interface MapEventDeps {
  readonly makeEventStamp: () => Effect.Effect<{ eventId: EventId; createdAt: string }>;
  readonly nextEventId: Effect.Effect<EventId>;
  readonly emit: (events: ReadonlyArray<ProviderRuntimeEvent>) => Effect.Effect<void>;
}
/**
 * Maps a raw Copilot SDK `SessionEvent` to zero or more `ProviderRuntimeEvent`s.
 * Pure with respect to the adapter factory — depends only on `session`, `event`,
 * and the three helpers threaded through `deps`.
 */
export const mapEvent = (
  deps: MapEventDeps,
  session: ActiveCopilotSession,
  event: SessionEvent,
): Effect.Effect<ReadonlyArray<ProviderRuntimeEvent>> =>
  Effect.gen(function* () {
    const turnId = session.activeTurnId;
    const stamp = yield* deps.makeEventStamp();
    const raw = {
      source: "copilot.sdk.session-event" as const,
      method: event.type,
      payload: event,
    };

    const subagentEvents = mapCopilotSubagentEvent(session, event, stamp.eventId);
    if (subagentEvents) return subagentEvents;

    switch (event.type) {
      case "session.mode_changed": {
        session.appliedMode = event.data.newMode;
        return [
          {
            ...eventBase({
              eventId: stamp.eventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              raw,
            }),
            type: "session.configured",
            payload: { config: { providerModeId: event.data.newMode } },
          },
        ];
      }
      case "assistant.turn_start": {
        const eventTurnId = TurnId.make(event.data.turnId);
        return [
          {
            ...eventBase({
              eventId: stamp.eventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              turnId: eventTurnId,
              raw,
            }),
            type: "turn.started",
            payload: session.model ? { model: session.model } : {},
          },
        ];
      }
      case "assistant.message_delta":
        return [
          {
            ...eventBase({
              eventId: stamp.eventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              ...(turnId ? { turnId } : {}),
              itemId: event.data.messageId,
              raw,
            }),
            type: "content.delta",
            payload: {
              streamKind: "assistant_text",
              delta: event.data.deltaContent,
            },
          },
        ];
      case "assistant.reasoning_delta":
        return [
          {
            ...eventBase({
              eventId: stamp.eventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              ...(turnId ? { turnId } : {}),
              itemId: event.data.reasoningId,
              raw,
            }),
            type: "content.delta",
            payload: {
              streamKind: "reasoning_text",
              delta: event.data.deltaContent,
            },
          },
        ];
      case "assistant.message":
        return [
          {
            ...eventBase({
              eventId: stamp.eventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              ...(turnId ? { turnId } : {}),
              itemId: event.data.messageId,
              raw,
            }),
            type: "item.completed",
            payload: {
              itemType: "assistant_message",
              status: "completed",
              title: "Assistant message",
              detail: event.data.content,
              data: event.data,
            },
          },
        ];
      case "assistant.reasoning":
        return [
          {
            ...eventBase({
              eventId: stamp.eventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              ...(turnId ? { turnId } : {}),
              itemId: event.data.reasoningId,
              raw,
            }),
            type: "item.completed",
            payload: {
              itemType: "reasoning",
              status: "completed",
              title: "Assistant reasoning",
              detail: event.data.content,
              data: event.data,
            },
          },
        ];
      case "assistant.usage": {
        if (event.agentId || event.data.parentToolCallId || event.data.initiator) return [];
        if (event.data.inputTokens === undefined && event.data.outputTokens === undefined)
          return [];
        const usage = normalizeUsage(event);
        const input = event.data.inputTokens ?? 0;
        const output = event.data.outputTokens ?? 0;
        const subtotal = input + output;
        if (![input, output, subtotal].every((n) => Number.isSafeInteger(n) && n >= 0)) return [];
        const accounting = makeTokenUsageAccounting({
          scope: "item",
          scopeId: `${session.session.sessionId}:${event.id}`,
          usage,
          processedTokens: subtotal,
          canonical: {
            version: 2,
            source: "provider-reported",
            basis: "copilot-api-call-cache-inclusion-unverified",
            completeness: "partial",
            inputTokens: null,
            outputTokens: event.data.outputTokens ?? null,
            cacheReadTokens: null,
            cacheWriteTokens: null,
            reasoningTokens: null,
            reportedTotal: null,
            subtotal,
            model: event.data.model,
            raw: {
              input: event.data.inputTokens ?? null,
              output: event.data.outputTokens ?? null,
              cacheRead: event.data.cacheReadTokens ?? null,
              cacheWrite: event.data.cacheWriteTokens ?? null,
              reasoning: event.data.reasoningTokens ?? null,
            },
          },
        });
        return [
          {
            ...eventBase({
              eventId: stamp.eventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              ...(turnId ? { turnId } : {}),
              raw,
            }),
            type: "thread.token-usage.updated",
            payload: accounting ? { accounting } : {},
          },
        ];
      }
      case "session.idle": {
        const readyEventId = yield* deps.nextEventId;
        return [
          {
            ...eventBase({
              eventId: stamp.eventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              ...(turnId ? { turnId } : {}),
              raw,
            }),
            type: "turn.completed",
            payload: {
              state: event.data.aborted ? "interrupted" : "completed",
              ...(session.lastUsage ? { usage: session.lastUsage } : {}),
            },
          },
          {
            ...eventBase({
              eventId: readyEventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              raw,
            }),
            type: "session.state.changed",
            payload: { state: "ready", reason: "session.idle" },
          },
        ];
      }
      case "abort":
        return [
          {
            ...eventBase({
              eventId: stamp.eventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              ...(turnId ? { turnId } : {}),
              raw,
            }),
            type: "turn.aborted",
            payload: { reason: event.data.reason },
          },
        ];
      case "session.error":
        return [
          {
            ...eventBase({
              eventId: stamp.eventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              ...(turnId ? { turnId } : {}),
              raw,
            }),
            type: "runtime.error",
            payload: {
              message: event.data.message,
              class: "provider_error",
              detail: event.data,
            },
          },
        ];
      case "tool.execution_start": {
        const toolName = event.data.toolName ?? "";
        if (isBigbudPlanTrackingToolName(toolName)) {
          const payload = normalizeBigbudPlanTrackingPayload(event.data.arguments);
          if (!turnId || !payload) {
            return [];
          }
          const fingerprint = buildBigbudPlanTrackingFingerprint(turnId, payload);
          if (session.lastPlanFingerprint === fingerprint) {
            return [];
          }
          session.planTrackingToolCallIds.add(event.data.toolCallId);
          session.lastPlanFingerprint = fingerprint;
          return [
            {
              ...eventBase({
                eventId: stamp.eventId,
                createdAt: event.timestamp,
                threadId: session.threadId,
                sessionEpoch: session.sessionEpoch,
                turnId,
                raw,
              }),
              type: "turn.plan.updated",
              payload,
            },
          ];
        }
        const isBrowserTool = /browser|navigate|screenshot|web_search|websearch/i.test(toolName);
        return [
          {
            ...eventBase({
              eventId: stamp.eventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              ...(turnId ? { turnId } : {}),
              itemId: event.data.toolCallId,
              raw,
            }),
            type: "item.started",
            payload: {
              itemType:
                event.data.mcpToolName || isBrowserTool ? "mcp_tool_call" : "dynamic_tool_call",
              status: "inProgress",
              title: event.data.toolName,
              ...(event.data.arguments ? { data: event.data.arguments } : {}),
            },
          },
        ];
      }
      case "tool.execution_complete":
        if (session.planTrackingToolCallIds.has(event.data.toolCallId)) {
          session.planTrackingToolCallIds.delete(event.data.toolCallId);
          return [];
        }
        return [
          {
            ...eventBase({
              eventId: stamp.eventId,
              createdAt: event.timestamp,
              threadId: session.threadId,
              sessionEpoch: session.sessionEpoch,
              ...(turnId ? { turnId } : {}),
              itemId: event.data.toolCallId,
              raw,
            }),
            type: "item.completed",
            payload: {
              itemType: "dynamic_tool_call",
              status: event.data.success ? "completed" : "failed",
              title: "Tool call",
              ...((event.data.result?.detailedContent ?? event.data.result?.content)
                ? { detail: event.data.result?.detailedContent ?? event.data.result?.content }
                : {}),
              data: event.data,
            },
          },
        ];
      case "user_input.requested":
      case "user_input.completed":
        // Copilot question prompts are already surfaced via the authoritative
        // onUserInputRequest callback in Adapter.ts, which creates the pending
        // request record and synthetic canonical events under the same requestId.
        // Re-emitting the SDK session events here introduces a second requestId
        // for the same prompt, which leaves the visible UI prompt disconnected
        // from the actual pending callback.
        return [];
      default:
        return [];
    }
  });
