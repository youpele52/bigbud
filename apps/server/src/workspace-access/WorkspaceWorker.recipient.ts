import { CommandId, EventId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { assertSavedWorktreeIdentity } from "../git/Layers/WorktreeSavedIdentity.ts";
import {
  getOrchestrationThread,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import type { AssignmentSlot } from "../orchestration-tools/ThreadAssignmentSlots.ts";
import { stableThreadToolId } from "../orchestration-tools/ThreadOrchestrationTools.origins.ts";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import type { Grant } from "./WorkspaceTaskAccess.types.ts";
import type { WorkspaceClause } from "./WorkspaceTaskIntent.ts";
import type { WorkerTarget } from "./WorkspaceWorker.target.ts";
import { publishParentWorkerReport, readParentWorkerReport } from "./WorkspaceWorker.thread.ts";

const denied = () => Effect.fail(new Error("Existing worker recipient is unavailable or changed."));
const kind = "workspace.worker.recipient-report";

// The verified user clause names a publication destination, never a provider session.
// A separate disposable process owns the worker ID, tools, epoch and cancellation.
export const prepareWorkerRecipient = Effect.fn("WorkspaceWorker.prepareRecipient")(function* (
  engine: OrchestrationEngineShape,
  access: typeof WorkspaceTaskAccess.Service,
  input: {
    sql: SqlClient.SqlClient;
    clause: WorkspaceClause;
    callerId: string;
    privateProvider?: import("./WorkspaceWorker.recovery.private.ts").PrivateParent | undefined;
    callerProjectId: string;
    destination: Grant["destination"];
    target: WorkerTarget;
    projectBinding?: string | undefined;
  },
) {
  const { clause, callerId, callerProjectId, destination, target } = input;
  const { recipientId } = clause;
  const lookup = engine.readEventsByCommandId;
  if (
    !lookup ||
    !recipientId ||
    recipientId === callerId ||
    clause.workers !== 1 ||
    !clause.targets[0] ||
    clause.targets.length !== 1 ||
    !destination.projectId ||
    (clause.targets[0].relative
      ? destination.scope !== "file"
      : destination.scope !== "subtree" ||
        destination.suffix.length !== 0 ||
        destination.leafIdentity !== destination.rootIdentity ||
        destination.worktreePath ||
        clause.targets[0].folder ||
        target.cwd !== destination.canonicalRoot) ||
    !destination.leafIdentity ||
    destination.worktreePath !== clause.targets[0].worktreePath ||
    (destination.worktreePath &&
      (!input.projectBinding || target.cwd !== destination.worktreePath)) ||
    !["inspect", "edit"].includes(clause.action)
  )
    return null;
  const id = ThreadId.make(recipientId);
  const caller = ThreadId.make(callerId);
  const { backendId, executionTargetId } = destination.owner;
  const resolve = Effect.gen(function* () {
    const source = yield* getOrchestrationThread(engine, caller);
    const recipient = yield* getOrchestrationThread(engine, id);
    if (
      !source ||
      source.id !== caller ||
      source.parentThread ||
      (input.privateProvider &&
        (source.modelSelection.provider !== input.privateProvider ||
          source.runtimeMode !== "approval-required" ||
          (source.providerRuntimeExecutionTargetId ?? source.executionTargetId ?? "local") !==
            "local" ||
          (source.workspaceExecutionTargetId ?? source.executionTargetId ?? "local") !== "local" ||
          recipient?.runtimeMode !== "approval-required")) ||
      source.projectId !== callerProjectId ||
      source.deletedAt ||
      source.deletingAt ||
      source.archivedAt ||
      !recipient ||
      recipient.id !== id ||
      recipient.parentThread ||
      recipient.purpose === "side-chat" ||
      recipient.archivedAt ||
      recipient.deletingAt ||
      recipient.deletedAt ||
      (recipient.worktreePath ?? undefined) !== destination.worktreePath ||
      recipient.projectId !== destination.projectId ||
      (recipient.providerRuntimeExecutionTargetId ?? recipient.executionTargetId ?? "local") !==
        "local" ||
      (recipient.workspaceExecutionTargetId ?? recipient.executionTargetId ?? "local") !==
        executionTargetId ||
      recipient.modelSelection.provider !== "codex" ||
      !recipient.modelSelection.model.trim() ||
      (recipient.modelSelection.options && Object.keys(recipient.modelSelection.options).length) ||
      (recipient.session &&
        (recipient.session.threadId !== id ||
          (recipient.session.providerName && recipient.session.providerName !== "codex")))
    )
      return null;
    if (recipient.worktreePath && executionTargetId === "local")
      yield* assertSavedWorktreeIdentity(input.sql, id);
    const open = yield* access.findOpen({ backendId, threadId: id });
    if (open?.task.assignmentId) return null;
    return {
      id,
      ...(input.privateProvider
        ? { caller: [source.createdAt, source.projectId, source.modelSelection] }
        : {}),
      createdAt: recipient.createdAt,
      projectId: recipient.projectId,
      ...(recipient.worktreePath
        ? { worktreePath: recipient.worktreePath, branch: recipient.branch }
        : {}),
      model: recipient.modelSelection.model,
      runtimeMode: recipient.runtimeMode,
      interactionMode: recipient.interactionMode,
      executionTargetId,
    };
  }).pipe(Effect.mapError(() => new Error("Worker recipient could not be verified.")));
  const frozen = yield* resolve;
  if (!frozen) return null;
  const verify = Effect.gen(function* () {
    if (!isDeepStrictEqual(yield* resolve, frozen)) return yield* denied();
  });
  const ids = (slot: AssignmentSlot) => {
    const key = JSON.stringify([slot.assignmentId, "recipient", id]);
    return {
      commandId: CommandId.make(stableThreadToolId("command", key)),
      activityId: EventId.make(stableThreadToolId("activity", key)),
    };
  };
  const read = Effect.fn("WorkspaceWorker.readRecipientReport")(function* (slot: AssignmentSlot) {
    const { commandId, activityId } = ids(slot);
    const events = yield* lookup(commandId);
    if (!events.length) return;
    for (const event of events) {
      if (
        event.type !== "thread.activity-appended" ||
        event.commandId !== commandId ||
        event.aggregateId !== id ||
        event.payload.threadId !== id
      )
        continue;
      const { activity } = event.payload;
      const value = activity.payload as Record<string, unknown> | null;
      if (
        activity.kind === kind &&
        activity.id === activityId &&
        activity.turnId === null &&
        value?.source === "isolated-codex" &&
        value.callerThreadId === caller &&
        value.assignmentId === slot.assignmentId &&
        value.workerId === slot.workerId &&
        typeof value.report === "string" &&
        value.report.length > 0 &&
        value.report.length <= 4096
      )
        return value.report;
    }
    return yield* denied();
  });
  const publish = Effect.fn("WorkspaceWorker.publishRecipient")(function* (
    slot: AssignmentSlot,
    report: string,
    authorize: Effect.Effect<void, Error>,
  ) {
    const { assignmentId, createdAt, workerId } = slot;
    let committed = yield* read(slot);
    if (committed === undefined) {
      const { commandId, activityId } = ids(slot);
      yield* authorize;
      yield* engine.dispatch({
        type: "thread.activity.append",
        commandId,
        threadId: id,
        createdAt,
        activity: {
          id: activityId,
          kind,
          turnId: null,
          tone: "info",
          createdAt,
          summary: `Isolated worker report: ${report}`,
          payload: {
            source: "isolated-codex",
            callerThreadId: caller,
            assignmentId,
            workerId,
            report,
          },
        },
      });
      committed = yield* read(slot);
    }
    if (committed !== report) return yield* denied();
    yield* authorize;
    yield* publishParentWorkerReport(engine, caller, slot, report, authorize);
  });
  const replay = Effect.fn("WorkspaceWorker.replayRecipient")(function* (slot: AssignmentSlot) {
    const report = yield* read(slot);
    if (report && (yield* readParentWorkerReport(engine, caller, slot)) === report) return report;
    return undefined;
  });
  return {
    verify,
    publish,
    replay,
    title: "Isolated recipient assignment",
    target: { ...target, model: frozen.model },
    binding: JSON.stringify(["recipient", input.projectBinding, frozen]),
  };
});
