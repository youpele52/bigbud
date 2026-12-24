import { randomUUID } from "node:crypto";
import { CommandId, MessageId } from "@bigbud/contracts/core/baseSchemas.ts";
import * as Effect from "effect/Effect";
import { deny, snapshot, type Store } from "./WorkspaceTaskAccess.store.ts";
import type { Grant, Origin, TaskRef } from "./WorkspaceTaskAccess.types.ts";

export const choicePrefix = "workspace-choice:";
type Challenge = TaskRef & { challengeId: string };
interface Row {
  commandId: CommandId;
  messageId: MessageId;
  destinationId: string;
  createdAt: string;
  submitted: number;
  deferred: number | null;
}
export function makeChoiceStore({ sql, current }: Store) {
  const lookup = Effect.fn("WorkspaceChoice.lookup")(function* (ref: Challenge) {
    const [row] =
      yield* sql<Row>`SELECT b.command_id AS commandId,b.message_id AS messageId,b.destination_id AS destinationId,b.created_at AS createdAt,b.submitted,b.deferred_sequence AS deferred
      FROM workspace_choice_bindings b JOIN workspace_tasks t USING(task_id,revision,challenge_id)
      WHERE t.task_id=${ref.taskId} AND t.thread_id=${ref.threadId} AND t.backend_id=${ref.backendId}
      AND t.revision=${ref.revision} AND t.challenge_id=${ref.challengeId} AND t.status='pending'`;
    return row;
  });
  const reserve = Effect.fn("WorkspaceChoice.reserve")(function* (ref: Challenge, grant: Grant) {
    const task = yield* current(ref);
    if (task.status !== "pending" || task.challengeId !== ref.challengeId)
      return yield* deny("stale question");
    const destinationId = grant.destination.id;
    const matches = task.grants.filter((g) => g.destination.id === destinationId);
    if (matches.length !== 1 || (yield* snapshot(matches[0]!)) !== (yield* snapshot(grant)))
      return yield* deny("invalid option");
    const existing = yield* lookup(ref);
    if (existing?.deferred) {
      // A new authenticated click replaces the undeliverable turn atomically.
      const changed =
        yield* sql`UPDATE workspace_tasks SET sequence=${existing.deferred} WHERE task_id=${ref.taskId}
      AND status='pending' AND challenge_id=${ref.challengeId} AND sequence<${existing.deferred} RETURNING task_id`;
      if (!changed.length) return yield* deny("stale choice turn");
      yield* sql`DELETE FROM workspace_choice_bindings WHERE task_id=${ref.taskId}`;
    } else if (existing) {
      // An interrupted dispatch retries the exact same idempotent engine command.
      if (existing.destinationId !== destinationId || existing.submitted)
        return yield* deny("choice already submitted");
      return existing;
    }
    const row = {
      commandId: CommandId.make(choicePrefix + randomUUID()),
      messageId: MessageId.make(choicePrefix + randomUUID()),
      destinationId,
      createdAt: new Date().toISOString(),
      submitted: 0,
      deferred: null,
    };
    yield* sql`INSERT INTO workspace_choice_bindings(task_id,revision,challenge_id,destination_id,command_id,message_id,created_at)
      VALUES(${ref.taskId},${ref.revision},${ref.challengeId},${destinationId},${row.commandId},${row.messageId},${row.createdAt})`;
    return row;
  }, sql.withTransaction);
  const submitted = (row: Row) =>
    sql`UPDATE workspace_choice_bindings SET submitted=1 WHERE command_id=${row.commandId} AND message_id=${row.messageId}`;
  // Called inside answer's transaction. Any failed grant update or issue rolls back the consume.
  const consume = Effect.fn("WorkspaceChoice.consume")(function* (
    ref: Challenge,
    origin: Origin,
    grant: Grant,
  ) {
    const rows =
      yield* sql`DELETE FROM workspace_choice_bindings WHERE task_id=${ref.taskId} AND revision=${ref.revision}
      AND challenge_id=${ref.challengeId} AND command_id=${origin.commandId} AND message_id=${origin.messageId}
      AND destination_id=${grant.destination.id} RETURNING task_id`;
    if (rows.length !== 1) return yield* deny("stale choice delivery");
  });
  // Keep the click retryable on this same verified delivery, including across restart.
  const defer = Effect.fn("WorkspaceChoice.defer")(function* (
    ref: Challenge,
    origin: Origin,
    grant: Grant,
  ) {
    const changed =
      yield* sql`UPDATE workspace_choice_bindings SET deferred_sequence=${origin.turnSequence}
    WHERE task_id=${ref.taskId} AND revision=${ref.revision} AND challenge_id=${ref.challengeId}
    AND command_id=${origin.commandId} AND message_id=${origin.messageId} AND destination_id=${grant.destination.id}
    AND (deferred_sequence IS NULL OR deferred_sequence=${origin.turnSequence}) RETURNING task_id`;
    if (!changed.length) return yield* deny("stale choice turn");
  });
  const rejected = (row: Row) =>
    sql`DELETE FROM workspace_choice_bindings WHERE submitted=0 AND command_id=${row.commandId} AND message_id=${row.messageId}`;
  return { lookup, reserve, submitted, consume, defer, rejected };
}
