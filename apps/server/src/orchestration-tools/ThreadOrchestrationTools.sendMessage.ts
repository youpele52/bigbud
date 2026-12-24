import { CommandId, MessageId, type ThreadId } from "@bigbud/contracts";
import { Effect } from "effect";

import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ThreadDelegationRepositoryShape } from "../persistence/Services/ThreadDelegations.ts";
import type { ThreadCoordinationDeps } from "./ThreadCoordinationConfirmation.ts";
import { admitThreadAssignment } from "./ThreadAssignmentGate.ts";
import { requireThreadCoordinationAccess } from "./ThreadOrchestrationTools.access.ts";
import { resolveThreadToolParticipants } from "./ThreadOrchestrationTools.participants.ts";
import { stableThreadToolId } from "./ThreadOrchestrationTools.origins.ts";

type SendThreadMessageOutcome =
  | { readonly delivery: "started" }
  | { readonly delivery: "queued"; readonly queuePosition: number };

function outcomeFromEvents(input: {
  readonly commandId: string;
  readonly events: ReadonlyArray<{
    readonly commandId: string | null;
    readonly type: string;
    readonly payload: unknown;
  }>;
}): SendThreadMessageOutcome | null {
  const events = input.events.filter((event) => event.commandId === input.commandId);
  if (events.some((event) => event.type === "thread.message-sent")) {
    return { delivery: "started" };
  }
  const queued = events.find((event) => event.type === "thread.prompt-queued");
  if (!queued || typeof queued.payload !== "object" || queued.payload === null) return null;
  const position = (queued.payload as { queuePosition?: unknown }).queuePosition;
  return typeof position === "number" ? { delivery: "queued", queuePosition: position } : null;
}

export const sendThreadMessageViaOrchestration = Effect.fn("sendThreadMessageViaOrchestration")(
  function* (input: {
    readonly orchestrationEngine: OrchestrationEngineShape;
    readonly threadDelegationRepository: ThreadDelegationRepositoryShape;
    /** Cross-project confirmation handles; absent means cross-project sends are refused. */
    readonly coordination?: ThreadCoordinationDeps | undefined;
    readonly callerThreadId: ThreadId;
    readonly threadId: ThreadId;
    readonly message: string;
    readonly delivery: "auto" | "queue";
    readonly invocationId: string;
  }) {
    const message = input.message.trim();
    if (message.length === 0 || message.length > 32_000) {
      return yield* Effect.fail(new Error("Message must be between 1 and 32000 characters."));
    }
    const { callerThread: caller, targetThread: target } = yield* resolveThreadToolParticipants({
      ...input,
      operation: "send",
    });
    if (target.archivedAt !== null || target.deletingAt) {
      return yield* Effect.fail(new Error(`Thread '${input.threadId}' is not available.`));
    }
    const assignment = yield* admitThreadAssignment({
      kind: "send",
      callerThreadId: caller.id,
      callerProjectId: caller.projectId,
      projectId: target.projectId,
      threadId: target.id,
      task: message,
      invocationId: input.invocationId,
      delivery: input.delivery,
    });
    const identity =
      assignment?.slot.assignmentId ??
      `${input.callerThreadId}\n${input.threadId}\n${input.invocationId}`;
    const messageId = MessageId.make(stableThreadToolId("message", identity));
    const commandId = CommandId.make(stableThreadToolId("command", identity));
    const readEventsByCommandId = input.orchestrationEngine.readEventsByCommandId;
    if (!readEventsByCommandId) {
      return yield* Effect.fail(new Error("Command event lookup is not available."));
    }
    const committedOutcome = outcomeFromEvents({
      commandId,
      events: yield* readEventsByCommandId(commandId),
    });
    // Replay first: a committed send returns its outcome without a new confirmation.
    if (committedOutcome) {
      if (assignment) yield* assignment.delivered;
      return committedOutcome;
    }
    if (assignment?.slot.deliveredAt) {
      return yield* Effect.fail(
        new Error("The original assignment outcome is no longer available."),
      );
    }
    if (!assignment) {
      const access = yield* requireThreadCoordinationAccess({
        ...input,
        mode: "message",
        callerThread: caller,
        targetThread: target,
        targetProjectId: target.projectId,
        acceptProjectReference: true,
      });
      if (access.kind !== "allowed") return access.result;
    } else yield* assignment.pickup;
    yield* input.orchestrationEngine.dispatch({
      type: "thread.message.submit",
      commandId,
      threadId: target.id,
      message: { messageId, text: message },
      originSegments: [
        {
          kind: "crossThreadAgent",
          actor: "agent",
          text: message,
          sourceThreads: [{ threadId: caller.id, title: caller.title }],
          verified: true,
        },
      ],
      delivery: input.delivery,
      createdAt: assignment?.slot.createdAt ?? new Date().toISOString(),
    });
    const events = yield* readEventsByCommandId(commandId);
    const outcome = outcomeFromEvents({ commandId, events });
    if (outcome) {
      if (assignment) yield* assignment.delivered;
      return outcome;
    }
    return yield* Effect.fail(
      new Error(`Committed send command '${commandId}' did not produce a delivery outcome.`),
    );
  },
  Effect.scoped,
);
