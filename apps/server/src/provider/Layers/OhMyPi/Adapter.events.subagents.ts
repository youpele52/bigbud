import { rememberBoundedIdentity } from "../Claude/Adapter.dedup.ts";
import type { TaskUpdatedPayload } from "@bigbud/contracts";
import { normalizeSubagentMetrics } from "@bigbud/shared/providerSubagents";
import {
  providerSubagentEvent,
  providerSubagentTaskId,
  type ProviderSubagentEventBase,
} from "../../providerSubagents.ts";
import { isRecord, normalizeString } from "../Pi/Adapter.utils.ts";

export function isTerminalWorkerStatus(
  value: unknown,
): value is "completed" | "failed" | "aborted" {
  return value === "completed" || value === "failed" || value === "aborted";
}

export function createWorkerMapper(sessionId: string) {
  const live = new Map<string, string>();
  const rows = new Map<string, TaskUpdatedPayload>();
  const owners = new Map<string, string>();
  const ended = new Set<string>();
  let ordinal = 0;

  function map(frame: Record<string, unknown>, base: ProviderSubagentEventBase) {
    const payload = frame.payload;
    if (!isRecord(payload)) return [];
    const progress = isRecord(payload.progress) ? payload.progress : undefined;
    const id = normalizeString(payload.id ?? progress?.id);
    if (!id || ended.has(id)) return [];
    const previous = rows.get(id);
    if (frame.type === "subagent_event") {
      const event = payload.event;
      if (previous && isRecord(event) && event.type === "tool_execution_start") {
        const call = normalizeString(event.toolCallId);
        if (call) owners.set(call, id);
      } else if (isRecord(event) && event.type === "tool_execution_end") {
        const call = normalizeString(event.toolCallId);
        if (call && owners.get(call) === id) owners.delete(call);
      }
      return [];
    }
    const snapshot = frame.type === "subagent_snapshot";
    const lifecycle = frame.type === "subagent_lifecycle";
    if (!snapshot && !lifecycle && frame.type !== "subagent_progress") return [];
    if (!previous && !snapshot && (!lifecycle || payload.status !== "started")) return [];
    if (snapshot && payload.status !== "running" && payload.status !== "pending") return [];
    const status = lifecycle ? payload.status : "started";
    const terminal = isTerminalWorkerStatus(status);
    if (status !== "started" && !terminal) return [];
    const taskId = providerSubagentTaskId("ohMyPi", base.threadId, sessionId, id);
    const call = normalizeString(payload.parentToolCallId) ?? previous?.parentToolUseId;
    const parent = call ? owners.get(call) : undefined;
    const turnId = previous ? previous.turnId : base.turnId;
    const { turnId: _current, ...envelope } = base;
    const event = providerSubagentEvent(
      { ...envelope, ...(turnId ? { turnId } : {}) },
      {
        taskId,
        nativeId: id,
        agentId: id,
        turnId,
        status: status === "started" ? "inProgress" : status === "aborted" ? "stopped" : status,
        subject: payload.description ?? progress?.description ?? previous?.subject ?? payload.agent,
        subagentType: payload.agent ?? previous?.subagentType,
        prompt: payload.task ?? previous?.prompt,
        background:
          typeof payload.detached === "boolean"
            ? payload.detached
            : (previous?.background ?? (lifecycle && !terminal ? false : undefined)),
        parentToolUseId: call,
        parentAgentId: parent && parent !== id ? parent : previous?.parentAgentId,
        parentTaskId:
          parent && parent !== id
            ? providerSubagentTaskId("ohMyPi", base.threadId, sessionId, parent)
            : previous?.parentTaskId,
        model: progress?.resolvedModelIdentity ?? progress?.resolvedModel ?? previous?.model,
        effort: progress?.resolvedThinkingLevel ?? previous?.effort,
        progressSummary:
          progress?.stage ??
          progress?.currentToolIntent ??
          progress?.lastIntent ??
          previous?.progressSummary,
        lastToolName: progress?.currentTool ?? previous?.lastToolName,
        metrics: {
          totalTokens: progress?.tokens,
          toolUses: progress?.toolCount,
          durationMs: progress?.durationMs,
          costUsd: progress?.cost,
        },
        previousMetrics: previous?.metrics ? normalizeSubagentMetrics(previous.metrics) : undefined,
        createdAt: previous?.createdAt ?? base.createdAt,
        endedAt: terminal ? base.createdAt : undefined,
        source: "observed",
        freshness: {
          sessionEpoch: String(base.sessionEpoch),
          sourcePriority: 3,
          providerTimestamp: base.createdAt,
          observedOrdinal: ++ordinal,
        },
      },
    );
    if (terminal) {
      live.delete(taskId);
      rows.delete(id);
      rememberBoundedIdentity(ended, id, 2048);
      for (const [key, owner] of owners) if (owner === id) owners.delete(key);
    } else {
      live.set(taskId, id);
      rows.set(id, event.payload);
    }
    return [event];
  }
  return { map, live: live as ReadonlyMap<string, string> };
}
