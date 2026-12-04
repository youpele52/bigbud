import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

/** Live-only organiser attention for a displayed terminal agent approval. */
export const raiseTerminalAgentApproval = (
  sql: SqlClient.SqlClient,
  input: { threadId: string; terminalId: string; runtimeGeneration: string; raisedAt: string },
) =>
  sql<{ threadId: string }>`INSERT INTO terminal_agent_approval_attention
      (thread_id, terminal_id, runtime_generation, raised_at)
    SELECT ${input.threadId}, ${input.terminalId}, ${input.runtimeGeneration}, ${input.raisedAt}
    WHERE EXISTS (SELECT 1 FROM projection_threads WHERE thread_id = ${input.threadId}
      AND deleted_at IS NULL AND purpose = 'standard')
    ON CONFLICT (thread_id, terminal_id) DO UPDATE SET
      runtime_generation = excluded.runtime_generation, raised_at = excluded.raised_at
    RETURNING thread_id AS "threadId"`.pipe(Effect.map((rows) => rows.length > 0));

export const clearTerminalAgentApproval = (
  sql: SqlClient.SqlClient,
  threadId: string,
  terminalId: string,
) =>
  sql<{ threadId: string }>`DELETE FROM terminal_agent_approval_attention
    WHERE thread_id = ${threadId} AND terminal_id = ${terminalId}
    RETURNING thread_id AS "threadId"`.pipe(Effect.map((rows) => rows.length > 0));

/** Hook observation never survives a restart, so neither does its attention. */
export const clearAllTerminalAgentApprovals = (sql: SqlClient.SqlClient) =>
  sql<{ threadId: string }>`DELETE FROM terminal_agent_approval_attention
    RETURNING thread_id AS "threadId"`.pipe(Effect.map((rows) => rows.map((row) => row.threadId)));
