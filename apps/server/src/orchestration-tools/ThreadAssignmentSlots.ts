import { isDeepStrictEqual } from "node:util";
import { Effect, Semaphore } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { Grant, TaskRef } from "../workspace-access/WorkspaceTaskAccess.types.ts";
import { snapshot } from "../workspace-access/WorkspaceTaskAccess.store.ts";
import type { WorkspaceUserSegment } from "../workspace-access/WorkspaceTaskIntent.provenance.ts";
import {
  interpretWorkspaceRequest,
  type WorkspaceClause,
} from "../workspace-access/WorkspaceTaskIntent.ts";
import { parseRequestedModelSelection } from "./ThreadOrchestrationTools.modelChoice.ts";
import { delegationError, stableThreadToolId } from "./ThreadOrchestrationTools.origins.ts";

/** Only the trusted intent resolver supplies this, never the provider or tool request. */
export interface AssignmentProof {
  readonly parent: TaskRef;
  readonly origin: WorkspaceUserSegment;
  readonly clause: WorkspaceClause;
  readonly ordinal: number;
  readonly grants: readonly Grant[];
}

export type AssignmentRequest = {
  readonly callerThreadId: string;
  readonly callerProjectId: string;
  readonly projectId: string;
  readonly invocationId: string;
  readonly task: string;
} & (
  | {
      readonly kind: "create" | "worker";
      readonly workerBinding?: string;
      readonly title: string;
      readonly watchForCompletion: boolean;
      readonly modelSelection: unknown;
      readonly sourceMessageId: string;
    }
  | { readonly kind: "send"; readonly threadId: string; readonly delivery: "auto" | "queue" }
);

export interface AssignmentSlot {
  readonly assignmentId: string;
  readonly workerId: string;
  readonly sourceId: string;
  readonly invocationId: string;
  readonly createdAt: string;
  readonly deliveredAt: string | null;
  readonly grantsJson: string;
  readonly homeId: string;
  readonly digest: string;
}

function slotPayload(request: AssignmentRequest, proof: AssignmentProof, grantsJson: string) {
  const { parent, origin, clause, ordinal } = proof;
  const originJson = JSON.stringify([origin.commandId, origin.messageId, origin.sourceSequence]);
  const clauseId = `${clause.start}:${clause.end}`;
  const assignmentId = stableThreadToolId(
    "assignment",
    JSON.stringify([parent.backendId, parent.taskId, originJson, clauseId, ordinal]),
  );
  const workerId =
    request.kind === "send" ? request.threadId : stableThreadToolId("thread", assignmentId);
  const sourceId = request.kind !== "send" ? request.sourceMessageId : "";
  const invocationKey = stableThreadToolId(
    "invocation",
    JSON.stringify([
      parent.backendId,
      request.callerThreadId,
      request.kind,
      sourceId,
      request.invocationId,
    ]),
  );
  const digest = stableThreadToolId(
    "payload",
    JSON.stringify([
      parent.threadId,
      parent.revision,
      request.kind,
      request.projectId,
      workerId,
      request.task,
      request.kind !== "send"
        ? [
            request.title,
            request.watchForCompletion,
            parseRequestedModelSelection(request.modelSelection) ?? request.modelSelection,
          ]
        : request.delivery,
      grantsJson,
      ...(request.kind === "worker" && request.workerBinding ? [request.workerBinding] : []),
    ]),
  );
  return {
    assignmentId,
    workerId,
    sourceId,
    invocationKey,
    originJson,
    clauseId,
    grantsJson,
    digest,
  };
}

const denied = (reason: string) => Effect.fail(new Error(`Assignment refused: ${reason}.`));

const lockOwners = new WeakMap<SqlClient.SqlClient, Semaphore.Semaphore[]>();
export const makeThreadAssignmentSlots = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Serialize retries through watch/result persistence. Fixed stripes bound memory; SQL and
  // stable command IDs, not this process-local optimization, own restart idempotency.
  const stripes = lockOwners.get(sql) ?? Array.from({ length: 64 }, () => Semaphore.makeUnsafe(1));
  lockOwners.set(sql, stripes);
  const lock = (slot: AssignmentSlot) =>
    stripes[Number.parseInt(slot.assignmentId.slice(-2), 16) % stripes.length]!.takeScoped(1);

  // Read through the parent on every pickup and every operation. A missing/deleted parent,
  // changed revision, suspended task or recursive assignment never falls back to home access.
  const check = Effect.fn("assignment.check")(function* (
    assignmentId: string,
    workerId: string,
    operation?: Grant,
  ) {
    const [row] = yield* sql<{ grants: string }>`SELECT s.grants_json AS grants
      FROM thread_assignment_slots s JOIN workspace_tasks p ON p.task_id = s.parent_task_id
      WHERE s.assignment_id = ${assignmentId} AND s.worker_id = ${workerId}
      AND p.backend_id = s.backend_id AND p.thread_id = s.caller_id AND p.assignment_id IS NULL
      AND p.status = 'active' AND p.revision = s.parent_revision`.pipe(
      Effect.mapError(delegationError),
    );
    if (!row) return yield* denied("parent is no longer active");
    if (operation) {
      const normalized = yield* snapshot(operation).pipe(Effect.mapError(delegationError));
      const grants: Grant[] = JSON.parse(row.grants);
      if (!grants.some((grant) => JSON.stringify(grant) === normalized)) {
        return yield* denied("operation outside the worker grant");
      }
    }
  });

  // Recovery compares the frozen payload; it may never mint a replacement slot or alias.
  const matches = Effect.fn("assignment.matches")(function* (
    slot: AssignmentSlot,
    request: AssignmentRequest,
    proof: AssignmentProof,
  ) {
    const grants = yield* Effect.forEach(proof.grants, snapshot).pipe(
      Effect.mapError(delegationError),
    );
    const key = slotPayload(request, proof, `[${grants.toSorted().join(",")}]`);
    return (
      key.assignmentId === slot.assignmentId &&
      key.workerId === slot.workerId &&
      key.digest === slot.digest &&
      key.grantsJson === slot.grantsJson &&
      request.projectId === slot.homeId &&
      key.sourceId === slot.sourceId &&
      request.invocationId === slot.invocationId
    );
  });

  const reserve = Effect.fn("assignment.reserve")(function* (
    request: AssignmentRequest,
    proof: AssignmentProof,
  ) {
    const { parent, origin, clause, ordinal, grants } = proof;
    const intent = interpretWorkspaceRequest(origin);
    const destination = grants[0]?.destination;
    if (
      intent.kind !== "new" ||
      !intent.clauses.some((c) => isDeepStrictEqual(c, clause)) ||
      origin.threadId !== parent.threadId ||
      !destination ||
      clause.targets.length !== 1 ||
      (clause.recipientId !== undefined &&
        (request.kind !== "worker" ||
          !request.workerBinding ||
          clause.workers !== 1 ||
          clause.recipientId === parent.threadId)) ||
      (clause.action !== "inspect" && clause.action !== "edit") ||
      destination.owner.backendId !== parent.backendId ||
      grants.some(
        (g) =>
          !isDeepStrictEqual(g.destination, destination) ||
          !(
            request.kind === "worker"
              ? clause.action === "inspect"
                ? ["worker-inspect"]
                : ["worker-inspect", "worker-propose"]
              : clause.action === "inspect"
                ? ["inspect", "read", "search", "metadata"]
                : ["inspect", "read", "search", "metadata", "edit", "create", "replace"]
          ).includes(g.operation),
      ) ||
      !Number.isSafeInteger(ordinal) ||
      ordinal < 0 ||
      !Number.isSafeInteger(clause.workers) ||
      ordinal >= clause.workers ||
      parent.threadId !== request.callerThreadId ||
      grants.length > 64 ||
      !request.invocationId.trim() ||
      request.projectId !== (destination.projectId ?? request.callerProjectId)
    ) {
      return yield* denied("explicit worker and matching destination required");
    }
    const snapshots = yield* Effect.forEach(grants, snapshot).pipe(
      Effect.mapError(delegationError),
    );
    const key = slotPayload(request, proof, `[${snapshots.toSorted().join(",")}]`);
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const [slot] = yield* sql<AssignmentSlot>`INSERT INTO thread_assignment_slots
        (assignment_id,backend_id,parent_task_id,caller_id,origin_json,clause_id,ordinal,parent_revision,
         home_id,worker_id,grants_json,payload_digest,source_id,invocation_id,created_at)
        SELECT ${key.assignmentId},${parent.backendId},${parent.taskId},${parent.threadId},${key.originJson},
          ${key.clauseId},${ordinal},${parent.revision},${request.projectId},${key.workerId},${key.grantsJson},
          ${key.digest},${key.sourceId},${request.invocationId},${new Date().toISOString()}
        WHERE EXISTS (SELECT 1 FROM workspace_task_turns WHERE task_id=${parent.taskId}
          AND revision=${parent.revision} AND command_id=${origin.commandId} AND message_id=${origin.messageId}
          AND segment_id=${String(origin.sourceSequence)})
        ON CONFLICT(assignment_id) DO UPDATE SET assignment_id=excluded.assignment_id
          WHERE payload_digest=excluded.payload_digest
        RETURNING assignment_id AS assignmentId, worker_id AS workerId, home_id AS homeId,
          source_id AS sourceId, invocation_id AS invocationId, created_at AS createdAt,
          delivered_at AS deliveredAt, grants_json AS grantsJson, payload_digest AS digest`;
          if (!slot) return yield* denied("changed payload or stale origin");
          yield* check(slot.assignmentId, slot.workerId);
          const allowed = yield* sql<{
            snapshot: string;
          }>`SELECT snapshot FROM workspace_task_grants
        WHERE task_id=${parent.taskId}`;
          if (!snapshots.every((value) => allowed.some((row) => row.snapshot === value))) {
            return yield* denied("worker grant exceeds parent");
          }
          const [alias] =
            yield* sql`INSERT INTO thread_assignment_invocations VALUES (${key.invocationKey},${slot.assignmentId})
        ON CONFLICT(invocation_key) DO UPDATE SET assignment_id=excluded.assignment_id
        WHERE assignment_id=excluded.assignment_id RETURNING assignment_id`;
          if (!alias) return yield* denied("invocation already reserved another slot");
          return slot;
        }),
      )
      .pipe(Effect.mapError(delegationError));
  });

  // Claims are recoverable until one caller wins the start CAS. There is no native
  // idempotency key, so a missing result after start is uncertain, never a new launch.
  const claimWorker = Effect.fn("assignment.claimWorker")(function* (slot: AssignmentSlot) {
    const [row] = yield* sql<{
      started: string | null;
      ready: string | null;
      delivered: string | null;
    }>`
      UPDATE thread_assignment_slots SET claimed_at=coalesce(claimed_at,${new Date().toISOString()})
      WHERE assignment_id=${slot.assignmentId} AND worker_id=${slot.workerId}
        AND EXISTS (SELECT 1 FROM workspace_tasks p WHERE p.task_id=parent_task_id
          AND p.status='active' AND p.revision=parent_revision AND p.assignment_id IS NULL)
        RETURNING started_at AS started,report_ready_at AS ready,delivered_at AS delivered`.pipe(
      Effect.mapError(delegationError),
    );
    if (!row) return yield* denied("inactive worker claim");
    if (row.delivered) return "delivered" as const;
    if (row.ready) return "report-ready" as const;
    return row.started ? ("uncertain" as const) : ("claimed" as const);
  });

  const startWorker = Effect.fn("assignment.startWorker")(function* (slot: AssignmentSlot) {
    const rows =
      yield* sql`UPDATE thread_assignment_slots SET started_at=${new Date().toISOString()}
      WHERE assignment_id=${slot.assignmentId} AND worker_id=${slot.workerId} AND claimed_at IS NOT NULL
        AND started_at IS NULL AND delivered_at IS NULL
        AND EXISTS (SELECT 1 FROM workspace_tasks p WHERE p.task_id=parent_task_id
          AND p.status='active' AND p.revision=parent_revision AND p.assignment_id IS NULL)
        RETURNING assignment_id`.pipe(Effect.mapError(delegationError));
    return rows.length === 1;
  });

  const reportReady = Effect.fn("assignment.reportReady")(function* (
    slot: AssignmentSlot,
    report: string | null,
  ) {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* check(slot.assignmentId, slot.workerId);
          const rows =
            yield* sql`UPDATE thread_assignment_slots SET report_ready_at=${new Date().toISOString()}
        WHERE assignment_id=${slot.assignmentId} AND started_at IS NOT NULL AND report_ready_at IS NULL
        AND delivered_at IS NULL RETURNING assignment_id`;
          if (!rows.length) return yield* denied("unexpected worker result");
          if (report !== null)
            yield* sql`INSERT INTO workspace_worker_report_outbox(assignment_id,report)
        VALUES(${slot.assignmentId},${report})`;
        }),
      )
      .pipe(Effect.mapError(delegationError));
  });

  const pendingReport = Effect.fn("assignment.pendingReport")(function* (slot: AssignmentSlot) {
    yield* check(slot.assignmentId, slot.workerId);
    const [row] = yield* sql<{ report: string }>`SELECT report FROM workspace_worker_report_outbox
      WHERE assignment_id=${slot.assignmentId}`.pipe(Effect.mapError(delegationError));
    return row?.report;
  });

  const finishWorker = Effect.fn("assignment.finishWorker")(function* (slot: AssignmentSlot) {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* check(slot.assignmentId, slot.workerId);
          const rows =
            yield* sql`UPDATE thread_assignment_slots SET delivered_at=coalesce(delivered_at,${new Date().toISOString()})
        WHERE assignment_id=${slot.assignmentId} AND report_ready_at IS NOT NULL RETURNING assignment_id`;
          if (!rows.length) return yield* denied("worker report not ready");
          yield* sql`DELETE FROM workspace_worker_report_outbox WHERE assignment_id=${slot.assignmentId}`;
        }),
      )
      .pipe(Effect.mapError(delegationError));
  });

  const delivered = (slot: AssignmentSlot) =>
    sql`UPDATE thread_assignment_slots
    SET delivered_at=${new Date().toISOString()} WHERE assignment_id=${slot.assignmentId} AND delivered_at IS NULL`.pipe(
      Effect.mapError(delegationError),
      Effect.asVoid,
    );
  const pending = (backendId: string) =>
    sql<{ assignmentId: string; origin: string; workerId: string }>`
    SELECT s.assignment_id AS assignmentId, s.origin_json AS origin, s.worker_id AS workerId FROM thread_assignment_slots s
    JOIN workspace_tasks p ON p.task_id=s.parent_task_id AND p.status='active' AND p.revision=s.parent_revision
    WHERE s.backend_id=${backendId} AND s.delivered_at IS NULL AND (s.started_at IS NULL OR s.report_ready_at IS NOT NULL) ORDER BY s.created_at LIMIT 100`.pipe(
      Effect.mapError(delegationError),
    );
  // Called on lifecycle change and restart by a qualified isolation owner. Cancellation is
  // idempotent by assignment ID; failed or interrupted delivery remains in the outbox.
  const drainCancellations = Effect.fn("assignment.drainCancellations")(function* (
    backendId: string,
    cancel: (
      binding: Pick<AssignmentSlot, "assignmentId" | "workerId">,
    ) => Effect.Effect<void, Error>,
  ) {
    const rows = yield* sql<{ assignmentId: string; workerId: string; completed: string | null }>`
      SELECT c.assignment_id AS assignmentId,c.worker_id AS workerId,s.delivered_at AS completed
      FROM thread_assignment_cancellations c LEFT JOIN thread_assignment_slots s ON s.assignment_id=c.assignment_id
      WHERE c.backend_id=${backendId} ORDER BY c.rowid LIMIT 100`.pipe(
      Effect.mapError(delegationError),
    );
    for (const row of rows) {
      if (!row.completed) yield* cancel({ assignmentId: row.assignmentId, workerId: row.workerId });
      yield* sql`DELETE FROM thread_assignment_cancellations WHERE assignment_id=${row.assignmentId}`.pipe(
        Effect.mapError(delegationError),
      );
    }
    return rows.length;
  });
  return {
    reserve,
    matches,
    check,
    delivered,
    pending,
    lock,
    drainCancellations,
    claimWorker,
    startWorker,
    reportReady,
    pendingReport,
    finishWorker,
  };
});
