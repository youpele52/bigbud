import { MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import { Effect, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

const decodeWorkspace = Schema.decodeUnknownEffect(NextTurnWorkspace);

export function makeLastDispatchedWorkspaceRepository(sql: SqlClient.SqlClient) {
  return {
    get: Effect.fn("LastDispatchedWorkspace.get")(function* (threadId: ThreadId) {
      const [row] = yield* sql<{
        readonly workspaceJson: string;
      }>`SELECT workspace_json AS "workspaceJson"
        FROM last_dispatched_workspaces WHERE thread_id = ${threadId}`;
      if (!row) return null;
      return yield* Schema.decodeUnknownEffect(NextTurnWorkspace)(JSON.parse(row.workspaceJson));
    }),
    record: Effect.fn("LastDispatchedWorkspace.record")(function* (input: {
      readonly threadId: ThreadId;
      readonly messageId: MessageId;
      readonly workspace: NextTurnWorkspace;
      readonly dispatchedAt: string;
    }) {
      yield* decodeWorkspace(input.workspace);
      yield* sql`INSERT INTO last_dispatched_workspaces (thread_id, workspace_json, message_id, dispatched_at)
        VALUES (${input.threadId}, ${JSON.stringify(input.workspace)}, ${input.messageId}, ${input.dispatchedAt})
        ON CONFLICT(thread_id) DO UPDATE SET
          workspace_json = excluded.workspace_json,
          message_id = excluded.message_id,
          dispatched_at = excluded.dispatched_at`;
    }),
  };
}

export const makeLastDispatchedWorkspaceRepositoryLive = Effect.fn(
  "makeLastDispatchedWorkspaceRepositoryLive",
)(function* () {
  const sql = yield* SqlClient.SqlClient;
  return makeLastDispatchedWorkspaceRepository(sql);
});

export type LastDispatchedWorkspaceRepository = ReturnType<
  typeof makeLastDispatchedWorkspaceRepository
>;
