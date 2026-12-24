import { createHash, randomUUID } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { makeStore, deny, present, snapshot, validOrigin } from "./WorkspaceTaskAccess.store.ts";
import { clearWorkspaceProgress } from "./WorkspaceProgress.ts";
import { previewTasks, removeWorkspaceProposal } from "./WorkspaceProposal.ts";
import { makeOperations } from "./WorkspaceTaskAccess.operations.ts";
import { hasCopyGrant, validateCopyRenewal } from "./WorkspaceCopyRenew.ts";
import { makeChoiceStore, choicePrefix } from "./WorkspaceChoice.store.ts";
import { sameRenewableGrant } from "./WorkspaceContinuity.ts";
import { withWorkspaceAccessEvents } from "./WorkspaceAccessView.events.ts";
import type { Admission, Grant, Origin, TaskRef, Turn } from "./WorkspaceTaskAccess.types.ts";

export function makeWorkspaceTaskAccess(sql: SqlClient.SqlClient) {
  let disabled = false;
  const store = makeStore(sql);
  const { current, inspect, issue, advance, generation } = store;
  const transaction = sql.withTransaction;
  const { consume, ...choices } = makeChoiceStore(store);
  const { cancel, liveRefs, ...operations } = makeOperations(store);
  const admitTransaction = Effect.fn("WorkspaceTaskAccess.admit")(function* (
    input: Admission,
    invalidated: TaskRef[],
  ) {
    if (disabled) return yield* deny("workspace access disabled");
    const { backendId, threadId, origin, grants, kind } = input;
    if (!validOrigin(input) || !grants.length || grants.length > 64)
      return yield* deny("invalid admission");
    const additional = input.additionalOrigins ?? [];
    if (
      additional.length > 4 ||
      additional.some(
        (other) =>
          other.turnSequence !== origin.turnSequence || !validOrigin({ ...input, origin: other }),
      ) ||
      (additional.length &&
        (input.kind !== "new" ||
          grants.some((g) => !["inspect", "metadata", "list", "browse"].includes(g.operation))))
    )
      return yield* deny("invalid queue admission");
    const snapshots = yield* Effect.forEach(grants, snapshot);
    const digest = createHash("sha256")
      .update(
        JSON.stringify([
          kind,
          input.sessionEpoch,
          input.turnId,
          origin.turnSequence,
          input.kind === "continue"
            ? input.askWhich
              ? [input.taskId, input.revision, "which"]
              : [input.taskId, input.revision]
            : input.assignmentId,
          snapshots,
          ...additional.map((other) => [other.commandId, other.messageId, other.sourceSequence]),
        ]),
      )
      .digest("hex");
    const [prior] = yield* sql<{
      task_id: string;
      revision: number;
      handle: string;
      generation: string;
      request_digest: string;
    }>`
 SELECT * FROM workspace_task_turns WHERE backend_id=${backendId} AND thread_id=${threadId} AND command_id=${origin.commandId}
 AND message_id=${origin.messageId} AND segment_id=${String(origin.sourceSequence)}`;
    if (prior) {
      if (input.kind === "continue" && (input.copyRenewal || hasCopyGrant(input.grants)))
        return yield* deny("copy continuation already consumed");
      if (prior.request_digest !== digest) return yield* deny("origin mismatch");
      const task = yield* inspect({ backendId, threadId, taskId: prior.task_id });
      return {
        ...task,
        handle:
          prior.generation === generation &&
          prior.revision === task.revision &&
          task.status === "active"
            ? prior.handle
            : null,
      };
    }
    if (input.kind === "continue") {
      const task = yield* current(input);
      if (task.status === "pending") return yield* deny("answer required");
      if (input.copyRenewal || hasCopyGrant(task.grants) || hasCopyGrant(grants)) {
        yield* validateCopyRenewal(sql, task, input);
      } else {
        const allowed = yield* Effect.forEach(task.grants, snapshot);
        if (
          snapshots.some(
            (s, index) =>
              !allowed.includes(s) &&
              (task.assignmentId ||
                !task.grants.some((old) => {
                  const next = grants[index]!;
                  // A read-only follow-up can discard review authority, never the reverse.
                  return (
                    sameRenewableGrant(old, next) ||
                    (old.operation === "review" &&
                      next.operation === "browse" &&
                      sameRenewableGrant(old, { ...next, operation: "review" }))
                  );
                })),
          )
        )
          return yield* deny("scope expansion");
      }
      if (input.askWhich) {
        if (
          task.assignmentId ||
          grants.length < 2 ||
          grants.length > 16 ||
          new Set(grants.map((g) => g.destination.id)).size !== grants.length ||
          grants.some((g) => !["inspect", "propose", "review", "browse"].includes(g.operation))
        )
          return yield* deny("invalid narrowing question");
        yield* advance(input, "pending", origin.turnSequence);
        yield* sql`UPDATE workspace_tasks SET challenge_id=${randomUUID()} WHERE task_id=${input.taskId}`;
      } else yield* advance(input, "active", origin.turnSequence);
      invalidated.push(task);
      // Narrow the assignment for the correction; omitted privileges must not leak into this turn.
      yield* sql`DELETE FROM workspace_task_grants WHERE task_id=${input.taskId}`;
    } else {
      const stale =
        yield* sql`SELECT 1 FROM workspace_tasks WHERE backend_id=${backendId} AND thread_id=${threadId} AND sequence>=${origin.turnSequence} LIMIT 1`;
      if (stale.length) return yield* deny("stale admission");
      const previous = yield* sql<{
        task_id: string;
        revision: number;
      }>`SELECT task_id,revision FROM workspace_tasks WHERE backend_id=${backendId} AND thread_id=${threadId} AND status IN ('pending','active','waiting','suspended')`;
      for (const row of previous) {
        const ref = { backendId, threadId, taskId: row.task_id, revision: row.revision };
        yield* advance(ref, "superseded");
        invalidated.push(ref);
      }
      // Retain a bounded replay window, never evicting unresolved operations. The newest sequence fences older admissions.
      yield* sql`DELETE FROM workspace_tasks WHERE task_id IN (SELECT task_id FROM workspace_tasks t WHERE backend_id=${backendId} AND thread_id=${threadId}
 AND NOT EXISTS(SELECT 1 FROM workspace_task_receipts r WHERE r.task_id=t.task_id AND r.status='unknown') ORDER BY sequence DESC LIMIT -1 OFFSET 100)`;
    }
    const taskId = input.kind === "continue" ? input.taskId : randomUUID();
    if (input.kind !== "continue") {
      yield* sql`INSERT INTO workspace_tasks(task_id,backend_id,thread_id,revision,status,challenge_id,assignment_id,sequence)
 VALUES(${taskId},${backendId},${threadId},1,${kind === "question" ? "pending" : "active"},${kind === "question" ? randomUUID() : null},${input.assignmentId ?? null},${origin.turnSequence})`;
    }
    for (const [index, value] of snapshots.entries()) {
      yield* sql`INSERT OR IGNORE INTO workspace_task_grants(task_id,destination_id,snapshot) VALUES(${taskId},${grants[index]!.destination.id},${value})`;
    }
    return yield* issue({ backendId, threadId, taskId }, input, origin, digest);
  }, transaction);

  const answer = Effect.fn("WorkspaceTaskAccess.answer")(function* (
    input: TaskRef & Turn & { origin: Origin; challengeId: string; choice: Grant },
  ) {
    const task = yield* current(input);
    if (!validOrigin(input) || task.status !== "pending" || task.challengeId !== input.challengeId)
      return yield* deny("invalid answer");
    const choice = yield* snapshot(input.choice);
    const bound = input.origin.commandId.startsWith(choicePrefix);
    const frozen = task.grants.find(
      (g) =>
        g.destination.id === input.choice.destination.id && g.operation === input.choice.operation,
    );
    if (
      !frozen ||
      ((yield* snapshot(frozen)) !== choice &&
        (!bound || !sameRenewableGrant(frozen, input.choice)))
    )
      return yield* deny("stale choice");
    if (bound) yield* consume(input, input.origin, input.choice);
    yield* advance(task, "active", input.origin.turnSequence);
    yield* sql`DELETE FROM workspace_task_grants WHERE task_id=${task.taskId}`;
    yield* sql`INSERT INTO workspace_task_grants(task_id,destination_id,snapshot) VALUES(${task.taskId},${input.choice.destination.id},${choice})`;
    if (input.choice.operation === "propose") {
      // A proposal must be based on a fresh read of exactly the selected leaf.
      const read = yield* snapshot({ ...input.choice, operation: "inspect" });
      yield* sql`INSERT INTO workspace_task_grants(task_id,destination_id,snapshot) VALUES(${task.taskId},${input.choice.destination.id},${read})`;
    }
    return yield* issue(task, input, input.origin);
  }, transaction);

  // Caller supplies fresh membership and owner resolution, never the saved snapshot from inspect.
  const resume = Effect.fn("WorkspaceTaskAccess.resume")(function* (
    input: TaskRef & Turn & { grants: readonly Grant[] },
  ) {
    const task = yield* current(input);
    if (
      hasCopyGrant(task.grants) ||
      !present(input.sessionEpoch, input.turnId) ||
      !["active", "suspended"].includes(task.status)
    )
      return yield* deny("not resumable");
    const expected = yield* Effect.forEach(task.grants, snapshot);
    const resolved = yield* Effect.forEach(input.grants, snapshot);
    if (expected.length !== resolved.length || expected.some((g) => !resolved.includes(g)))
      return yield* deny("changed destination");
    const reused =
      yield* sql`SELECT 1 FROM workspace_task_turns WHERE task_id=${task.taskId} AND session_epoch=${input.sessionEpoch}`;
    if (reused.length) return yield* deny("fresh epoch required");
    yield* advance(task, "active");
    return yield* issue(task, input);
  }, transaction);

  const transition = Effect.fn("WorkspaceTaskAccess.transition")(function* (
    ref: TaskRef,
    status: "waiting" | "suspended" | "completed" | "abandoned" | "revoked",
    continuationSequence?: number,
  ) {
    const task = yield* current(ref);
    if (
      continuationSequence !== undefined &&
      (status !== "suspended" ||
        !Number.isSafeInteger(continuationSequence) ||
        task.status === "pending" ||
        task.assignmentId)
    )
      return yield* deny("invalid suspension");
    if (
      (status === "waiting" || (status === "suspended" && continuationSequence === undefined)) &&
      task.status !== "active"
    )
      return yield* deny("invalid transition");
    yield* advance(task, status, continuationSequence);
    return yield* inspect(task);
  }, transaction);
  // A project worker has its own acknowledged native turn. Never lend it the
  // parent turn's handle, including during recovery with a new access generation.
  const workerTurn = Effect.fn("WorkspaceTaskAccess.workerTurn")(function* (
    parent: TaskRef,
    assignmentId: string,
    workerId: string,
    sessionEpoch: string,
  ) {
    const task = yield* current(parent);
    if (
      task.assignmentId ||
      task.status !== "active" ||
      !task.grants.every(
        (g) =>
          g.destination.scope === "subtree" &&
          ["worker-inspect", "worker-propose"].includes(g.operation),
      )
    )
      return yield* deny("invalid worker scope");
    const active =
      yield* sql`SELECT 1 FROM thread_assignment_slots WHERE assignment_id=${assignmentId} AND worker_id=${workerId}
      AND parent_task_id=${task.taskId} AND parent_revision=${task.revision} AND caller_id=${parent.threadId} AND backend_id=${parent.backendId}
      AND started_at IS NOT NULL AND report_ready_at IS NULL AND delivered_at IS NULL`;
    if (active.length !== 1) return yield* deny("worker is not running");
    return yield* issue(task, { turnId: assignmentId, sessionEpoch });
  }, transaction);
  const inspectTask = (ref: Parameters<typeof inspect>[0]) => transaction(inspect(ref));
  const invalidate = (ref: TaskRef) => {
    cancel(ref.taskId, ref.revision);
    removeWorkspaceProposal({ inspect: inspectTask }, ref);
    clearWorkspaceProgress({ inspect: inspectTask }, ref);
  };
  // Snapshot before querying: never cancel work admitted after this read. Only
  // retained preview/operation IDs are considered, not every historical task.
  const reconcileDeleted = Effect.fn("WorkspaceTaskAccess.reconcileDeleted")(function* () {
    const refs = [...liveRefs.values(), ...previewTasks({ inspect: inspectTask })];
    if (!refs.length) return;
    const ids = JSON.stringify([...new Set(refs.map((ref) => ref.taskId))]);
    const rows = yield* sql<{
      task_id: string;
      revision: number;
    }>`SELECT task_id,revision FROM workspace_tasks WHERE task_id IN (SELECT value FROM json_each(${ids}))`;
    const active = new Map(rows.map((row) => [row.task_id, row.revision]));
    for (const ref of refs) if (active.get(ref.taskId) !== ref.revision) invalidate(ref);
  });
  // Abort only after commit: a conflicting admission can roll back a supersession.
  const admit = Effect.fn("WorkspaceTaskAccess.commitAdmission")(function* (input: Admission) {
    yield* reconcileDeleted();
    const invalidated: TaskRef[] = [];
    const result = yield* admitTransaction(input, invalidated);
    for (const ref of invalidated) invalidate(ref);
    return result;
  });
  const cancelPrevious = (task: TaskRef) =>
    Effect.sync(() => invalidate({ ...task, revision: task.revision - 1 }));
  const change = (...args: Parameters<typeof transition>) =>
    Effect.tap(transition(...args), cancelPrevious);
  const findOpen = Effect.fn("WorkspaceTaskAccess.findOpen")(function* (
    caller: Pick<TaskRef, "backendId" | "threadId">,
  ) {
    const [active] = yield* sql<{
      task_id: string;
      sequence: number;
    }>`SELECT task_id,sequence FROM workspace_tasks
      WHERE backend_id=${caller.backendId} AND thread_id=${caller.threadId}
      AND status IN ('pending','active','waiting','suspended')`;
    if (!active) return null;
    const task = yield* inspect({ ...caller, taskId: active.task_id });
    return { task, sequence: active.sequence };
  }, transaction);
  // Roll back the feature, not the filesystem. Preserve all history and owner
  // evidence. Existing SQL triggers fence choices, report outboxes and workers.
  const disable = Effect.gen(function* () {
    disabled = true;
    yield* transaction(
      Effect.gen(function* () {
        yield* sql`UPDATE workspace_task_receipts SET status='unknown',updated_at=unixepoch() WHERE status='dispatched' AND task_id IN (SELECT task_id FROM workspace_tasks WHERE status IN ('pending','active','waiting','suspended'))`;
        yield* sql`UPDATE workspace_tasks SET revision=revision+1,status='revoked',challenge_id=NULL,updated_at=unixepoch() WHERE status IN ('pending','active','waiting','suspended')`;
      }),
    );
    yield* reconcileDeleted();
  }).pipe(Effect.uninterruptible);
  return {
    disable,
    choices,
    workerTurn,
    reconcileDeleted,
    ownsGeneration: (value: string) => generation === value,
    findOpen,
    admit,
    answer,
    resume: (input: Parameters<typeof resume>[0]) => Effect.tap(resume(input), cancelPrevious),
    transition: change,
    revoke: (ref: TaskRef) => change(ref, "revoked"),
    inspect: inspectTask,
    ...operations,
    settle: (...args: Parameters<typeof operations.settle>) =>
      Effect.tap(operations.settle(...args), () =>
        Effect.sync(() =>
          clearWorkspaceProgress({ inspect: inspectTask }, args[0], args[0].invocationId),
        ),
      ),
  };
}
export class WorkspaceTaskAccess extends Context.Service<
  WorkspaceTaskAccess,
  ReturnType<typeof makeWorkspaceTaskAccess>
>()("@bigbud/server/workspace-access/WorkspaceTaskAccess") {}
export const WorkspaceTaskAccessLive = Layer.effect(
  WorkspaceTaskAccess,
  Effect.gen(function* () {
    const access = withWorkspaceAccessEvents(makeWorkspaceTaskAccess(yield* SqlClient.SqlClient));
    if (process.env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1") {
      yield* access.disable.pipe(Effect.orDie);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM workspace_reference_pins`.pipe(Effect.orDie);
    }
    return access;
  }),
);
