import {
  cancelPrivateReservation,
  privateSlot,
  verifyPrivateReport,
} from "./WorkspaceWorker.recovery.private.ts";
import { workspaceUserSegments } from "./WorkspaceTaskIntent.provenance.ts";
import { interpretWorkspaceRequest } from "./WorkspaceTaskIntent.ts";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect, Option, Semaphore } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  ensureOrchestrationProjectState,
  getOrchestrationThread,
  OrchestrationEngineService,
} from "../orchestration/Services/OrchestrationEngine.ts";
import { IMPLICIT_APPROVAL_EVENT_WINDOW } from "../orchestration-tools/ThreadCoordinationConfirmation.implicit.ts";
import type { AssignmentSlot } from "../orchestration-tools/ThreadAssignmentSlots.ts";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import { isIsolatedCursor } from "../provider/Layers/Codex/Adapter.destination.ts";
import { ProviderSessionDirectory } from "../provider/Services/ProviderSessionDirectory.ts";
import { LocalWorkspaceAgent } from "../workspace-runtime/Services/LocalWorkspaceAgent.ts";
import { ServerSettingsService } from "../ws/serverSettings.ts";
import { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { WorkspaceIsolationSelection } from "./WorkspaceIsolationSelection.ts";
import { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { makeWorkspaceWorker } from "./WorkspaceWorker.ts";
import { recoveredWorkerRuntime } from "./WorkspaceWorker.runtime.ts";

interface Pending extends AssignmentSlot {
  rowId: number;
  started: string | null;
  ready: string | null;
  ordinal: number;
  callerId: string;
  taskId: string;
  sequence: number;
  revision: number;
}
const unavailable = () => Effect.fail(new Error("Worker recovery authorization unavailable."));
const failure = () => new Error("Worker recovery could not validate the current state.");

// Construct once, after projection recovery and before accepting new requests. A watchdog
// may repeat run. Only old reservations and safely staged outputs are dispatchable.
export const makeWorkspaceWorkerRecovery = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const access = yield* WorkspaceTaskAccess;
  const engine = yield* OrchestrationEngineService;
  const resolver = yield* WorkspaceDestinationResolver;
  const events = yield* OrchestrationEventStore;
  const directory = Option.getOrUndefined(yield* Effect.serviceOption(ProviderSessionDirectory));
  const settings = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
  const agent = Option.getOrUndefined(yield* Effect.serviceOption(LocalWorkspaceAgent));
  const isolation = Option.getOrUndefined(yield* Effect.serviceOption(WorkspaceIsolationSelection));
  const worker = yield* makeWorkspaceWorker({ engine, access, resolver, agent });
  const backendId = resolver.localOwner?.backendId;
  const before = new Date().toISOString();
  const cutoff = yield* sql<{
    id: number;
  }>`SELECT coalesce(max(rowid),0) AS id FROM thread_assignment_slots`.pipe(
    Effect.map((rows) => rows[0]?.id ?? 0),
    Effect.orElseSucceed(() => 0),
  );
  const single = Semaphore.makeUnsafe(1);
  let after = 0;
  const recover = Effect.fn("WorkspaceWorkerRecovery.recover")(function* (slot: Pending) {
    if (!backendId) return;
    const threadId = ThreadId.make(slot.callerId);
    const provider = privateSlot(slot.invocationId);
    if (provider && !slot.started) {
      yield* cancelPrivateReservation(
        sql,
        access,
        engine,
        { backendId, threadId, taskId: slot.taskId, revision: slot.revision },
        slot.assignmentId,
      );
      return;
    }
    if (!events.readThreadRecentUserTurnEvents) return;
    const history = yield* events.readThreadRecentUserTurnEvents({
      threadId,
      limit: IMPLICIT_APPROVAL_EVENT_WINDOW,
    });
    const start = history.findLast((e) => e.type === "thread.turn-start-requested");
    if (!start || start.sequence !== slot.sequence || start.payload.threadId !== threadId) return;
    const caller = yield* getOrchestrationThread(engine, threadId);
    if (!caller || caller.modelSelection?.provider !== (provider ?? "codex")) return;
    const [origin] = workspaceUserSegments(start, history);
    const intent = provider && origin ? interpretWorkspaceRequest(origin) : null;
    const recipientId =
      intent?.kind === "new" && intent.clauses.length === 1
        ? intent.clauses[0]?.recipientId
        : undefined;
    if (provider && (!slot.ready || !recipientId || !origin || caller.worktreePath)) return;
    const home = yield* ensureOrchestrationProjectState(engine, caller.projectId);
    if (!home || home.deletedAt || home.deletingAt) return;
    const homeTarget = caller.workspaceExecutionTargetId ?? caller.executionTargetId ?? "local";
    const remoteHome = homeTarget !== "local";
    if (
      remoteHome &&
      (caller.worktreePath ||
        !home.workspaceRoot ||
        caller.providerRuntimeExecutionTargetId !== "local" ||
        (home.workspaceExecutionTargetId ?? home.executionTargetId) !== homeTarget)
    )
      return;
    if (provider && remoteHome) return;
    const current = Effect.gen(function* () {
      if (provider && origin && recipientId)
        yield* verifyPrivateReport(
          sql,
          access,
          isolation,
          settings,
          directory,
          provider,
          origin,
          recipientId,
          backendId,
        );
      const task = yield* access.findOpen({ backendId, threadId });
      const latest = yield* getOrchestrationThread(engine, threadId);
      if (
        !task ||
        task.sequence !== slot.sequence ||
        task.task.taskId !== slot.taskId ||
        task.task.revision !== slot.revision ||
        task.task.status !== "active" ||
        task.task.assignmentId ||
        !latest ||
        latest.deletedAt ||
        latest.archivedAt ||
        latest.deletingAt ||
        latest.projectId !== caller.projectId ||
        latest.modelSelection?.provider !== (provider ?? "codex") ||
        latest.runtimeMode !== "approval-required" ||
        (latest.providerRuntimeExecutionTargetId ?? latest.executionTargetId ?? "local") !==
          "local" ||
        (latest.workspaceExecutionTargetId ?? latest.executionTargetId ?? "local") !== homeTarget ||
        ((remoteHome || provider) && !!latest.worktreePath) ||
        (latest.pendingTurnStart && latest.pendingTurnStart.requestedSequence !== slot.sequence)
      )
        return yield* unavailable();
    }).pipe(Effect.mapError(failure));
    yield* current;
    // Report delivery needs no process or credentials. A never-started job still needs
    // the original isolation fence plus fresh host opt-in and a new sandbox qualification.
    const launch = Effect.gen(function* () {
      if (provider || !isolation?.endpoint || !directory || !settings) return yield* unavailable();
      const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
      if (
        !binding ||
        binding.provider !== "codex" ||
        binding.threadId !== threadId ||
        !isIsolatedCursor(binding.resumeCursor) ||
        (binding.runtimeMode && binding.runtimeMode !== "approval-required") ||
        (binding.providerRuntimeExecutionTargetId ?? binding.executionTargetId ?? "local") !==
          "local" ||
        (binding.workspaceExecutionTargetId ?? binding.executionTargetId ?? "local") !==
          homeTarget ||
        (remoteHome &&
          (binding.providerRuntimeExecutionTargetId !== "local" ||
            process.env.BIGBUD_ISOLATED_CODEX_THREAD_ID !== threadId))
      )
        return yield* unavailable();
      const binary = (yield* settings.getSettings).providers.codex.binaryPath;
      if (!binary) return yield* unavailable();
      return recoveredWorkerRuntime(binary, isolation.endpoint);
    }).pipe(Effect.mapError(failure));
    yield* worker.recover(
      { backendId, start, history, turnId: start.eventId, sessionEpoch: "recovery" },
      {
        slot,
        privateProvider: provider,
        ordinal: slot.ordinal,
        taskId: slot.taskId,
        callerProjectId: caller.projectId,
        model: caller.modelSelection.model,
        cwd: home.workspaceRoot ?? "",
        ...(remoteHome
          ? { remoteHome: { executionTargetId: homeTarget, cwd: home.workspaceRoot! } }
          : {}),
        current,
        launch,
      },
    );
  });
  const pass = Effect.gen(function* () {
    if (!backendId) return;
    yield* worker.drain(backendId);
    const rows =
      yield* sql<Pending>`SELECT s.rowid AS rowId,s.assignment_id AS assignmentId,s.worker_id AS workerId,
      s.ordinal,s.caller_id AS callerId,s.parent_task_id AS taskId,p.sequence,p.revision,s.home_id AS homeId,
      s.source_id AS sourceId,s.invocation_id AS invocationId,s.grants_json AS grantsJson,s.payload_digest AS digest,
      s.created_at AS createdAt,s.delivered_at AS deliveredAt,s.started_at AS started,s.report_ready_at AS ready
      FROM thread_assignment_slots s JOIN workspace_tasks p ON p.task_id=s.parent_task_id
      WHERE s.backend_id=${backendId} AND p.backend_id=s.backend_id AND p.thread_id=s.caller_id
        AND p.status='active' AND p.revision=s.parent_revision AND p.assignment_id IS NULL
        AND s.delivered_at IS NULL AND s.rowid>${after}
        AND ((s.started_at IS NULL AND s.rowid<=${cutoff} AND s.created_at<=${before}) OR s.report_ready_at IS NOT NULL)
        AND json_extract(s.grants_json,'$[0].operation')='worker-inspect'
      ORDER BY s.rowid LIMIT 16`;
    yield* Effect.forEach(
      rows,
      (row) => recover(row).pipe(Effect.timeout("60 seconds"), Effect.ignore),
      { concurrency: 2, discard: true },
    );
    after = rows.length === 16 ? rows[rows.length - 1]!.rowId : 0;
    yield* worker.drain(backendId);
  });
  const run: Effect.Effect<void, Error> = single
    .withPermitsIfAvailable(1)(pass)
    .pipe(Effect.asVoid, Effect.mapError(failure));
  return { run };
});
