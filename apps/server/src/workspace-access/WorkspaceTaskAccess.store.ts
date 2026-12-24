import { randomUUID } from "node:crypto";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type {
  Caller,
  Grant,
  Origin,
  Status,
  Task,
  TaskRef,
  Turn,
} from "./WorkspaceTaskAccess.types.ts";
import {
  isUntrustedCommandId,
  isQueueFlushCommandId,
} from "../orchestration-tools/ThreadCoordinationConfirmation.trust.ts";

export class WorkspaceTaskDenied extends Data.TaggedError("WorkspaceTaskDenied")<{
  reason: string;
}> {}
export const deny = (reason: string) => Effect.fail(new WorkspaceTaskDenied({ reason }));
const grantSchema = Schema.Struct({
  destination: WorkspaceDestination,
  operation: Schema.NonEmptyString,
});
const decode = Schema.decodeUnknownEffect(grantSchema);
export const decodeSnapshot = Schema.decodeUnknownEffect(Schema.fromJsonString(grantSchema));
// Schema projection strips extra fields (including any ambient credentials) and fixes key order.
export const snapshot = (grant: Grant) =>
  Effect.map(decode(grant), (value) => JSON.stringify(value));
export const present = (...ids: string[]) =>
  ids.every((id) => typeof id === "string" && id.trim().length > 0);
export const validOrigin = (input: Caller & Turn & { origin: Origin }) => {
  const o = input.origin;
  return (
    present(
      input.backendId,
      input.threadId,
      input.sessionEpoch,
      input.turnId,
      o.commandId,
      o.messageId,
    ) &&
    o.threadId === input.threadId &&
    !isUntrustedCommandId(o.commandId) &&
    !isQueueFlushCommandId(o.commandId) &&
    Number.isSafeInteger(o.sourceSequence) &&
    Number.isSafeInteger(o.turnSequence) &&
    o.sourceSequence > 0 &&
    o.turnSequence > o.sourceSequence
  );
};
export const open = (status: Status) =>
  ["pending", "active", "waiting", "suspended"].includes(status);
export function makeStore(sql: SqlClient.SqlClient) {
  // A process restart invalidates every old handle, even if a provider reuses its IDs.
  const generation = randomUUID();
  const inspect = Effect.fn("WorkspaceTaskAccess.inspect")(function* (
    ref: Caller & { taskId: string },
  ) {
    const [row] = yield* sql<{
      revision: number;
      status: Status;
      challenge_id: string | null;
      assignment_id: string | null;
    }>`
 SELECT revision,status,challenge_id,assignment_id FROM workspace_tasks t WHERE task_id=${ref.taskId}
 AND backend_id=${ref.backendId} AND thread_id=${ref.threadId}
 AND EXISTS(SELECT 1 FROM projection_threads p WHERE p.thread_id=t.thread_id AND p.deleted_at IS NULL)`;
    if (!row) return yield* deny("missing task");
    const rows = yield* sql<{
      snapshot: string;
    }>`SELECT snapshot FROM workspace_task_grants WHERE task_id=${ref.taskId}`;
    const grants = yield* Effect.forEach(rows, (r) => decodeSnapshot(r.snapshot));
    return {
      backendId: ref.backendId,
      threadId: ref.threadId,
      taskId: ref.taskId,
      revision: row.revision,
      status: row.status,
      challengeId: row.challenge_id,
      assignmentId: row.assignment_id,
      grants,
    } satisfies Task;
  });
  const current = Effect.fn("WorkspaceTaskAccess.current")(function* (ref: TaskRef) {
    const task = yield* inspect(ref);
    if (task.revision !== ref.revision || !open(task.status)) return yield* deny("stale task");
    return task;
  });
  const advance = Effect.fn("WorkspaceTaskAccess.advance")(function* (
    ref: TaskRef,
    status: Status,
    sequence?: number,
  ) {
    const changed =
      yield* sql`UPDATE workspace_tasks SET revision=revision+1,status=${status},challenge_id=NULL,
 sequence=COALESCE(${sequence ?? null},sequence),updated_at=unixepoch()
 WHERE task_id=${ref.taskId} AND revision=${ref.revision} AND sequence<COALESCE(${sequence ?? null},sequence+1) RETURNING task_id`;
    if (!changed.length) return yield* deny("stale revision or origin");
    yield* sql`UPDATE workspace_task_receipts SET status='unknown',updated_at=unixepoch() WHERE task_id=${ref.taskId} AND status='dispatched'`;
  });
  const issue = Effect.fn("WorkspaceTaskAccess.issue")(function* (
    ref: Caller & { taskId: string },
    turn: Turn,
    origin?: Origin,
    digest?: string,
  ) {
    const task = yield* inspect(ref);
    const handle = randomUUID();
    const inserted =
      yield* sql`INSERT INTO workspace_task_turns(task_id,backend_id,thread_id,revision,command_id,message_id,segment_id,request_digest,turn_id,session_epoch,generation,handle)
 VALUES(${task.taskId},${task.backendId},${task.threadId},${task.revision},${origin?.commandId ?? null},${origin?.messageId ?? null},${origin ? String(origin.sourceSequence) : null},${digest ?? null},${turn.turnId},${turn.sessionEpoch},${generation},${handle})
 ON CONFLICT DO NOTHING RETURNING handle`;
    if (!inserted.length) return yield* deny("duplicate origin or turn");
    return { ...task, handle: task.status === "active" ? handle : null };
  });
  return { sql, generation, inspect, current, advance, issue };
}
export type Store = ReturnType<typeof makeStore>;
