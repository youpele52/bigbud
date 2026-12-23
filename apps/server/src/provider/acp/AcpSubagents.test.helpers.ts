/**
 * ACP v1 subagent messages shaped after the examples on
 * https://agentclientprotocol.com/protocol/v1/subagents (announcement, child tool call, child
 * permission request, idle `end_turn`, failed work and cancellation). Titles are illustrative.
 */
import type * as EffectAcpSchema from "effect-acp/schema";
import type { SubagentUpdate, SubagentUpdateNotification } from "effect-acp/subagents";

export const PARENT = "sess_parent";
export const CHILD = "sess_child_1";

/** `subagent_update` sent on `parent` (the spec's announcement, idle and failure examples). */
export function subagentUpdate(
  update: Omit<SubagentUpdate, "sessionUpdate">,
  parent: string = PARENT,
): SubagentUpdateNotification {
  return { sessionId: parent, update: { sessionUpdate: "subagent_update", ...update } };
}

/** The spec's announcement: a titled child that may be cancelled. */
export const announceChild = subagentUpdate({
  sessionId: CHILD,
  title: "Explore auth module",
  description: "Find where sessions are validated",
  capabilities: { cancel: {} },
});

export const childIdleEndTurn = subagentUpdate({
  sessionId: CHILD,
  state: { state: "idle", stopReason: "end_turn" },
});

export const childIdleError = subagentUpdate({
  sessionId: CHILD,
  state: { state: "idle", stopReason: "error" },
});

export const childIdleCancelled = subagentUpdate({
  sessionId: CHILD,
  state: { state: "idle", stopReason: "cancelled" },
});

export const childRunning = subagentUpdate({ sessionId: CHILD, state: { state: "running" } });

/** A child's own update: the spec's `tool_call` under the child's session ID. */
export function childToolCall(
  status: "pending" | "in_progress" | "completed" | "failed" = "pending",
  sessionId: string = CHILD,
): EffectAcpSchema.SessionNotification {
  return {
    sessionId,
    update:
      status === "pending"
        ? {
            sessionUpdate: "tool_call",
            toolCallId: "call_001",
            title: "Reading configuration file",
            kind: "read",
            status,
          }
        : { sessionUpdate: "tool_call_update", toolCallId: "call_001", status },
  } as EffectAcpSchema.SessionNotification;
}

export function agentText(sessionId: string, text: string): EffectAcpSchema.SessionNotification {
  return {
    sessionId,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
  } as EffectAcpSchema.SessionNotification;
}

/** The spec's child permission request: it names the child's session, not the parent's. */
export function permissionRequest(sessionId: string): EffectAcpSchema.RequestPermissionRequest {
  return {
    sessionId,
    toolCall: {
      toolCallId: "call_001",
      title: "Write config.json",
      kind: "edit",
      status: "pending",
    },
    options: [
      { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
      { optionId: "reject-once", name: "Reject", kind: "reject_once" },
    ],
  } as EffectAcpSchema.RequestPermissionRequest;
}
