import { rememberBoundedIdentity } from "../Claude/Adapter.dedup.ts";
import { randomUUID } from "node:crypto";
import {
  EventId,
  RuntimeItemId,
  type ProviderRuntimeEvent,
  type ThreadId,
  type TurnId,
} from "@bigbud/contracts";
import {
  classifyToolItemType,
  extractTextContent,
  isRecord,
  normalizeString,
  normalizeUsage,
} from "../Pi/Adapter.utils.ts";
import { makeTokenUsageAccounting } from "../ProviderUsageAccounting.ts";
import { canonicalUsage, sumUsageCounters } from "../ProviderUsageAccounting.canonical.ts";
import { createWorkerMapper } from "./Adapter.events.subagents.ts";
import { ToolOutput } from "./Adapter.events.output.ts";
import { mapDialog } from "./Adapter.events.ui.ts";

export function createOhMyPiEventMapper({
  threadId,
  sessionEpoch,
  sessionId,
}: {
  threadId: ThreadId;
  sessionEpoch: number;
  sessionId: string;
}) {
  const workers = createWorkerMapper(sessionId);
  const tools = new Map<string, string>();
  const output = new ToolOutput();
  const finished = new Set<string>();
  function map(frame: unknown, turnId?: TurnId): ProviderRuntimeEvent[] {
    if (!isRecord(frame) || typeof frame.type !== "string") return [];
    const base = {
      provider: "ohMyPi" as const,
      threadId,
      sessionEpoch,
      eventId: EventId.make(randomUUID()),
      createdAt: new Date().toISOString(),
      ...(turnId ? { turnId } : {}),
    };
    if (
      frame.type === "response" &&
      frame.command === "get_subagents" &&
      frame.success === true &&
      isRecord(frame.data) &&
      Array.isArray(frame.data.subagents)
    ) {
      return frame.data.subagents.flatMap((payload) =>
        map({ type: "subagent_snapshot", payload }, turnId),
      );
    }
    if (frame.type.startsWith("subagent_")) return workers.map(frame, base);
    const call = normalizeString(frame.toolCallId);
    if (frame.type === "extension_ui_request")
      return mapDialog(frame, base, call ? tools.get(call) : undefined);
    if (call && frame.type.startsWith("tool_")) {
      const itemId = RuntimeItemId.make(call);
      const title = normalizeString(frame.toolName) ?? tools.get(call) ?? "Tool";
      const itemType = classifyToolItemType(title);
      if (frame.type === "tool_execution_start") {
        output.delete(call);
        tools.set(call, title);
        return [
          {
            ...base,
            itemId,
            type: "item.started",
            payload: { itemType, title, status: "inProgress", data: frame.args },
          },
        ];
      }
      if (frame.type === "tool_execution_update" || frame.type === "tool_stream_update") {
        const update = frame.partialResult ?? frame.update;
        const text = typeof update === "string" ? update : extractTextContent(update);
        if (!text) return [];
        const delta = output.delta(call, text, frame.type === "tool_execution_update");
        return delta
          ? [
              {
                ...base,
                itemId,
                type: "content.delta",
                payload: {
                  streamKind: itemType === "command_execution" ? "command_output" : "unknown",
                  delta,
                },
              },
            ]
          : [];
      }
      if (frame.type === "tool_execution_end") {
        tools.delete(call);
        output.delete(call);
        const detail = extractTextContent(frame.result);
        return [
          {
            ...base,
            itemId,
            type: "item.completed",
            payload: {
              itemType,
              title,
              status: frame.isError ? "failed" : "completed",
              ...(detail ? { detail } : {}),
            },
          },
        ];
      }
    }
    const message = frame.message;
    if (!isRecord(message) || message.role !== "assistant") return [];
    const nativeId = normalizeString(frame.messageId) ?? normalizeString(message.id);
    if (!nativeId || finished.has(nativeId)) return [];
    const itemId = RuntimeItemId.make(`omp-${sessionEpoch}-${nativeId}`);
    if (frame.type === "message_update" && isRecord(frame.assistantMessageEvent)) {
      const { type, delta, contentIndex } = frame.assistantMessageEvent;
      if (
        (type !== "text_delta" && type !== "thinking_delta") ||
        typeof delta !== "string" ||
        !delta
      )
        return [];
      return [
        {
          ...base,
          itemId,
          type: "content.delta",
          payload: {
            streamKind: type === "thinking_delta" ? "reasoning_text" : "assistant_text",
            delta,
            ...(typeof contentIndex === "number" &&
            Number.isSafeInteger(contentIndex) &&
            contentIndex >= 0
              ? { contentIndex }
              : {}),
          },
        },
      ];
    }
    if (frame.type !== "message_end") return [];
    rememberBoundedIdentity(finished, nativeId, 2048);
    const events: ProviderRuntimeEvent[] = [];
    const usage = normalizeUsage(message.usage);
    if (usage && isRecord(message.usage)) {
      const accounting = makeTokenUsageAccounting({
        scope: "item",
        scopeId: `${sessionId}:${normalizeString(message.responseId) ?? itemId}`,
        usage,
        canonical: canonicalUsage({
          basis: "oh-my-pi-assistant-message",
          partial: true,
          inputTokens: sumUsageCounters(
            usage.inputTokens ?? null,
            usage.cachedInputTokens ?? null,
            usage.cacheWriteTokens ?? null,
          ),
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.cachedInputTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          reportedTotal: message.usage.totalTokens,
        }),
      });
      events.push({
        ...base,
        eventId: EventId.make(randomUUID()),
        itemId,
        type: "thread.token-usage.updated",
        payload: { usage, ...(accounting ? { accounting } : {}) },
      });
    }
    const detail = extractTextContent(message);
    events.push({
      ...base,
      itemId,
      type: "item.completed",
      payload: {
        itemType: "assistant_message",
        title: "Assistant message",
        status:
          message.stopReason === "error" || message.stopReason === "aborted"
            ? "failed"
            : "completed",
        ...(detail ? { detail } : {}),
      },
    });
    return events;
  }
  return {
    map,
    liveSubagents: workers.live,
    clearTurn() {
      tools.clear();
      output.clear();
    },
  };
}
