/**
 * Maps ACP subagent snapshots (`AcpSubagents.ts`) to the shared `providerSubagentEvent`, and
 * labels a child's approvals and questions for the parent thread. Shared by the Devin and
 * Antigravity adapters; only fields the agent reported are set.
 *
 * Status: `running` and `requires_action` are in progress; `idle` ends the current run as
 * `completed`, `stopped` (`cancelled`) or `failed` (`error`); no state yet is in progress, and
 * `unknown` or a newer state is in progress with stale activity. A later `running` reopens it.
 *
 * @module AcpSubagents.events
 */
import type { EventId, ThreadId, TurnId } from "@bigbud/contracts/core/baseSchemas";
import type { ProviderKind } from "@bigbud/contracts/orchestration/orchestration.provider";
import type { ProviderRuntimeEvent } from "@bigbud/contracts/orchestration/providerRuntime.events.ts";
import type { UserInputQuestion } from "@bigbud/contracts/orchestration/providerRuntime.payloads.ts";

import { providerSubagentEvent, providerSubagentTaskId } from "../providerSubagents.ts";
import type { AcpSubagentSnapshot } from "./AcpSubagents.ts";

type SubagentStatus = "inProgress" | "completed" | "failed" | "stopped";

export function acpSubagentStatus(subagent: Pick<AcpSubagentSnapshot, "state" | "stopReason">): {
  readonly status: SubagentStatus;
  readonly activityFresh: boolean;
} {
  switch (subagent.state) {
    case undefined:
    case "running":
    case "requires_action":
      return { status: "inProgress", activityFresh: true };
    case "idle":
      if (subagent.stopReason === "cancelled") return { status: "stopped", activityFresh: false };
      if (subagent.stopReason === "error") return { status: "failed", activityFresh: false };
      return { status: "completed", activityFresh: false };
    default:
      return { status: "inProgress", activityFresh: false };
  }
}

/** The name a child is shown under in the parent thread. */
export function acpSubagentLabel(subagent: Pick<AcpSubagentSnapshot, "title">) {
  return subagent.title ?? "Subagent";
}

/** A child's approval detail, prefixed with the subagent it came from. */
export function labelAcpSubagentDetail(subagent: AcpSubagentSnapshot, detail: string) {
  return `${acpSubagentLabel(subagent)}: ${detail}`;
}

/** A child's questions, each header prefixed with the subagent it came from. */
export function labelAcpSubagentQuestions(
  subagent: AcpSubagentSnapshot | undefined,
  questions: ReadonlyArray<UserInputQuestion>,
): ReadonlyArray<UserInputQuestion> {
  if (!subagent) return questions;
  return questions.map((question) => ({
    ...question,
    header: labelAcpSubagentDetail(subagent, question.header),
  }));
}

export function makeAcpSubagentEvent(input: {
  readonly stamp: { readonly eventId: EventId; readonly createdAt: string };
  readonly provider: ProviderKind;
  readonly threadId: ThreadId;
  readonly sessionEpoch: number;
  readonly turnId: TurnId | undefined;
  readonly subagent: AcpSubagentSnapshot;
  readonly rawPayload: unknown;
}): ProviderRuntimeEvent {
  const { subagent, provider, threadId, sessionEpoch } = input;
  const { status, activityFresh } = acpSubagentStatus(subagent);
  const terminal = status !== "inProgress";
  const taskId = (nativeId: string) =>
    providerSubagentTaskId(provider, threadId, sessionEpoch, nativeId);
  return providerSubagentEvent(
    {
      eventId: input.stamp.eventId,
      provider,
      threadId,
      createdAt: input.stamp.createdAt,
      sessionEpoch,
      ...(input.turnId ? { turnId: input.turnId } : {}),
      raw: { source: "acp.jsonrpc", method: "session/update", payload: input.rawPayload },
    },
    {
      taskId: taskId(subagent.sessionId),
      nativeId: subagent.sessionId,
      status,
      activityFresh,
      subject: subagent.title,
      description: subagent.description,
      subagentType: subagent.subagentType,
      model: subagent.model,
      prompt: subagent.prompt,
      background: subagent.background,
      metrics: subagent.metrics,
      depth: subagent.depth,
      ...(subagent.depth > 1 ? { parentTaskId: taskId(subagent.parentSessionId) } : {}),
      lastToolName: subagent.lastToolName,
      recentSteps: subagent.recentSteps,
      ...(terminal
        ? { resultSummary: subagent.text, endedAt: input.stamp.createdAt }
        : { progressSummary: subagent.text }),
      ...(status === "failed" || status === "stopped"
        ? { terminalReason: subagent.errorMessage ?? subagent.stopReason }
        : {}),
      source: "lifecycle",
      freshness: {
        sessionEpoch: String(sessionEpoch),
        sourcePriority: 4,
        observedOrdinal: subagent.revision,
      },
      createdAt: input.stamp.createdAt,
      turnId: input.turnId,
    },
  );
}
