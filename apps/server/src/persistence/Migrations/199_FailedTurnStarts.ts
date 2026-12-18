import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import type { MessageId, ThreadId } from "@bigbud/contracts";
import { makeFailTurnStart } from "../Layers/ProjectionTurns.failedStart.ts";

// A server restart drops the old in-memory adapter. Repair only its matching projection rows;
// runtime discovery owns session reconciliation. Do not retry messages or rewrite event history.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const failStart = makeFailTurnStart(sql);
  const failed = yield* sql<{
    threadId: ThreadId;
    messageId: MessageId;
    createdAt: string;
    detail: string;
    failureClass: string;
  }>`SELECT a.thread_id AS threadId, t.pending_message_id AS messageId, a.created_at AS createdAt,
      json_extract(a.payload_json,'$.detail') AS detail, json_extract(a.payload_json,'$.failureClass') AS failureClass
    FROM projection_thread_activities a INDEXED BY idx_projection_thread_activities_kind_created
    CROSS JOIN projection_turns t ON t.thread_id = a.thread_id AND t.requested_at = a.created_at
    WHERE a.kind = 'provider.turn.start.failed' AND json_valid(a.payload_json)
      AND t.pending_message_id = json_extract(a.payload_json,'$.messageId')
      AND t.state = 'running' AND t.usage_provider IN ('cliProxy', 'claudeAgent')
      AND json_extract(a.payload_json,'$.failureClass') = 'invalid-request'`;
  // Older watchdogs timestamped the failure, not the request. Only remove an orphan placeholder
  // when the thread has no pending gate and the same message failed *after* that start.
  yield* sql`DELETE FROM projection_turns WHERE row_id IN (
    SELECT t.row_id FROM projection_thread_activities a INDEXED BY idx_projection_thread_activities_kind_created
    CROSS JOIN projection_threads p ON p.thread_id = a.thread_id AND p.pending_turn_start_json IS NULL
    CROSS JOIN projection_turns t ON t.thread_id = a.thread_id AND t.turn_id IS NULL
    WHERE a.kind = 'provider.turn.start.failed' AND json_valid(a.payload_json)
      AND t.pending_message_id = json_extract(a.payload_json,'$.messageId') AND t.state = 'pending'
      AND t.requested_at <= a.created_at)`;
  for (const row of failed) yield* failStart(row);
});
