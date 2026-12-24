import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@bigbud/contracts/core/baseSchemas.ts";
import type { WorkerTarget } from "./WorkspaceWorker.target.ts";
import * as Effect from "effect/Effect";
import {
  getOrchestrationThread,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import type { AssignmentSlot } from "../orchestration-tools/ThreadAssignmentSlots.ts";
import {
  notifyDelegationLinked,
  stableThreadToolId,
} from "../orchestration-tools/ThreadOrchestrationTools.origins.ts";

// A server-authored activity, not a user message, inferred provider turn, or executable prompt.
const kind = "workspace.worker.report";
const reportId = (slot: AssignmentSlot) =>
  CommandId.make(stableThreadToolId("command", `${slot.assignmentId}:report`));

export const prepareWorkerThread = Effect.fn("WorkspaceWorker.prepareThread")(function* (
  engine: OrchestrationEngineShape,
  input: {
    callerId: string;
    callerProjectId: string;
    projectId: ProjectId;
    target: WorkerTarget;
    relative: string;
    propose?: boolean;
  },
) {
  const callerThreadId = ThreadId.make(input.callerId);
  const {
    projectId,
    target: { model, remoteHome },
  } = input;
  const caller = yield* getOrchestrationThread(engine, callerThreadId);
  const lookup = engine.readEventsByCommandId;
  if (
    !lookup ||
    !caller ||
    caller.projectId !== input.callerProjectId ||
    caller.deletedAt ||
    caller.deletingAt ||
    caller.archivedAt
  )
    return null;
  const title = `Isolated ${input.propose ? "proposal" : "inspection"}: ${input.relative}`.slice(
    0,
    200,
  );
  const publish = Effect.fn("WorkspaceWorker.publish")(function* (
    slot: AssignmentSlot,
    report: string,
    verify: Effect.Effect<void, Error>,
  ) {
    const childThreadId = ThreadId.make(slot.workerId);
    // Do not expose an addressable thread to other senders until the private process is
    // stopped. Only the reserved child ID is used; there is never a normal provider start.
    const createId = CommandId.make(stableThreadToolId("command", `${slot.assignmentId}:thread`));
    const created = yield* lookup(createId);
    yield* verify;
    if (!created.length)
      yield* engine.dispatch({
        type: "thread.create",
        commandId: createId,
        threadId: childThreadId,
        projectId,
        title,
        purpose: "standard",
        ...(remoteHome
          ? {
              providerRuntimeExecutionTargetId: "local",
              workspaceExecutionTargetId: remoteHome.executionTargetId,
            }
          : {}),
        modelSelection: { provider: "codex", model },
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        parentThread: {
          threadId: callerThreadId,
          projectId: caller.projectId,
          title: caller.title,
        },
        createdAt: slot.createdAt,
      });
    else if (
      !created.some(
        (e) =>
          e.type === "thread.created" &&
          e.payload.threadId === childThreadId &&
          e.payload.projectId === projectId &&
          e.payload.parentThread?.threadId === callerThreadId,
      )
    )
      return yield* Effect.fail(new Error("Conflicting worker thread receipt."));
    const child = yield* getOrchestrationThread(engine, childThreadId);
    if (
      !child ||
      child.projectId !== projectId ||
      child.deletedAt ||
      child.archivedAt ||
      child.deletingAt ||
      (remoteHome &&
        (child.providerRuntimeExecutionTargetId !== "local" ||
          child.workspaceExecutionTargetId !== remoteHome.executionTargetId)) ||
      child.parentThread?.threadId !== callerThreadId
    )
      return yield* Effect.fail(new Error("Worker thread is unavailable."));
    const { createdAt, assignmentId } = slot;
    const recorded = yield* lookup(reportId(slot));
    yield* verify;
    if (!recorded.length)
      yield* engine.dispatch({
        type: "thread.activity.append",
        commandId: reportId(slot),
        threadId: childThreadId,
        createdAt,
        activity: {
          id: EventId.make(stableThreadToolId("activity", `${assignmentId}:report`)),
          tone: "info",
          kind,
          summary: `Isolated worker report: ${report}`,
          payload: { assignmentId, report, source: "isolated-codex" },
          turnId: null,
          createdAt,
        },
      });
    else if ((yield* replay(slot)) !== report)
      return yield* Effect.fail(new Error("Conflicting worker report."));
    const links = yield* lookup(
      CommandId.make(stableThreadToolId("command", `${childThreadId}:linked`)),
    );
    yield* verify;
    if (links.length) {
      if (
        !links.some(
          (e) =>
            e.type === "thread.activity-appended" &&
            e.payload.threadId === callerThreadId &&
            e.payload.activity.kind === "delegation.child-linked" &&
            (e.payload.activity.payload as { childThreadId?: unknown } | null)?.childThreadId ===
              childThreadId,
        )
      )
        return yield* Effect.fail(new Error("Conflicting worker link."));
      return;
    }
    yield* notifyDelegationLinked(
      { orchestrationEngine: engine, callerThreadId },
      { childThreadId, sourceMessageId: MessageId.make(slot.sourceId) },
      projectId,
      title,
      createdAt,
    );
  });
  const replay = Effect.fn("WorkspaceWorker.replay")(function* (slot: AssignmentSlot) {
    if (!engine.readEventsByCommandId) return;
    const thread = yield* getOrchestrationThread(engine, ThreadId.make(slot.workerId));
    if (
      !thread ||
      thread.projectId !== projectId ||
      thread.deletedAt ||
      thread.deletingAt ||
      (remoteHome &&
        (thread.providerRuntimeExecutionTargetId !== "local" ||
          thread.workspaceExecutionTargetId !== remoteHome.executionTargetId)) ||
      thread.parentThread?.threadId !== callerThreadId
    )
      return;
    const events = yield* engine.readEventsByCommandId(reportId(slot));
    for (const event of events) {
      if (
        event.type !== "thread.activity-appended" ||
        event.payload.threadId !== slot.workerId ||
        event.payload.activity.kind !== kind
      )
        continue;
      const payload = event.payload.activity.payload as {
        assignmentId?: unknown;
        report?: unknown;
      } | null;
      if (payload?.assignmentId === slot.assignmentId && typeof payload.report === "string")
        return payload.report.slice(0, 4096);
    }
  });
  return { publish, replay, title };
});

// A provider notice is not durable delivery. Foreground and startup use the same
// inert parent activity and require an exact committed event before clearing the outbox.
const parentActivityId = (slot: AssignmentSlot) =>
  EventId.make(stableThreadToolId("activity", `${slot.assignmentId}:report`));

export const readParentWorkerReport = Effect.fn("WorkspaceWorker.readParentReport")(function* (
  engine: OrchestrationEngineShape,
  callerId: string,
  slot: AssignmentSlot,
) {
  if (!engine.readEventsByCommandId)
    return yield* Effect.fail(new Error("No report receipt lookup."));
  const commandId = reportId(slot);
  const events = yield* engine.readEventsByCommandId(commandId);
  if (!events.length) return undefined;
  for (const event of events) {
    if (
      event.type !== "thread.activity-appended" ||
      event.commandId !== commandId ||
      event.aggregateId !== callerId ||
      event.payload.threadId !== callerId
    )
      continue;
    const { activity } = event.payload;
    const value = activity.payload as {
      assignmentId?: unknown;
      report?: unknown;
      source?: unknown;
    } | null;
    if (
      activity.id === parentActivityId(slot) &&
      activity.kind === kind &&
      activity.turnId === null &&
      value?.assignmentId === slot.assignmentId &&
      value.source === "isolated-codex" &&
      typeof value.report === "string" &&
      value.report.length > 0 &&
      value.report.length <= 4096
    )
      return value.report;
  }
  return yield* Effect.fail(new Error("Conflicting worker report receipt."));
});

export const publishParentWorkerReport = Effect.fn("WorkspaceWorker.reportParent")(function* (
  engine: OrchestrationEngineShape,
  callerId: string,
  slot: AssignmentSlot,
  report: string,
  verify: Effect.Effect<void, Error>,
) {
  let committed = yield* readParentWorkerReport(engine, callerId, slot);
  if (committed === undefined) {
    yield* verify;
    yield* engine.dispatch({
      type: "thread.activity.append",
      commandId: reportId(slot),
      threadId: ThreadId.make(callerId),
      createdAt: slot.createdAt,
      activity: {
        id: parentActivityId(slot),
        tone: "info",
        kind,
        summary: `Isolated worker report: ${report}`,
        payload: { assignmentId: slot.assignmentId, report, source: "isolated-codex" },
        turnId: null,
        createdAt: slot.createdAt,
      },
    });
    committed = yield* readParentWorkerReport(engine, callerId, slot);
  }
  if (committed !== report)
    return yield* Effect.fail(new Error("Worker report delivery is unconfirmed."));
});
