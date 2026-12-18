import type * as SqlClient from "effect/unstable/sql/SqlClient";
import { Effect } from "effect";
import { toPersistenceSqlError } from "../Errors.ts";
import type { ProjectionTurnRepositoryShape } from "../Services/ProjectionTurns.ts";

// Before the Claude adapter validated images first, this specific local refusal was emitted
// *after* a synthetic turn.started. Never infer non-delivery from 'busy' or invalid-request alone.
export function legacyImageRejection(detail: string) {
  return /^Unsupported Claude image attachment type '(image\/[a-zA-Z0-9.+-]+)'\.$/.exec(
    detail,
  )?.[1];
}

export const makeFailTurnStart = (
  sql: SqlClient.SqlClient,
): ProjectionTurnRepositoryShape["failTurnStart"] =>
  Effect.fn("ProjectionTurns.failTurnStart")(
    function* (input) {
      const { threadId, messageId, createdAt } = input;
      const mime =
        input.failureClass === "invalid-request" ? legacyImageRejection(input.detail) : undefined;
      if (mime) {
        yield* sql`UPDATE projection_turns SET state = 'error', terminal_outcome = 'failed', completed_at = ${createdAt}
        WHERE thread_id = ${threadId} AND pending_message_id = ${messageId} AND requested_at = ${createdAt}
          AND turn_id IS NOT NULL AND state = 'running' AND terminal_outcome IS NULL
          AND assistant_message_id IS NULL AND checkpoint_turn_count IS NULL AND completed_at IS NULL
          AND usage_provider IN ('cliProxy', 'claudeAgent')
          AND EXISTS (SELECT 1 FROM projection_thread_messages m, json_each(m.attachments_json) a
            WHERE m.thread_id = ${threadId} AND m.message_id = ${messageId} AND m.role = 'user'
              AND json_extract(a.value, '$.type') = 'image' AND json_extract(a.value, '$.mimeType') = ${mime})
          AND NOT EXISTS (SELECT 1 FROM provider_dispatch_attempts d WHERE d.thread_id = ${threadId}
            AND d.message_id = ${messageId} AND d.state = 'provider-acknowledged')
          AND NOT EXISTS (SELECT 1 FROM provider_turn_liveness l WHERE l.thread_id = ${threadId}
            AND l.turn_id = projection_turns.turn_id)`;
      }
      yield* sql`DELETE FROM projection_turns WHERE thread_id = ${threadId} AND pending_message_id = ${messageId}
      AND turn_id IS NULL AND state = 'pending' AND requested_at = ${createdAt}`;
    },
    Effect.mapError(toPersistenceSqlError("ProjectionTurns.failTurnStart")),
  );
