import tickets from "../persistence/Migrations/206_WorkspacePublicationTickets.ts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import tasks from "../persistence/Migrations/200_WorkspaceTaskAccess.ts";
import transfers from "../persistence/Migrations/202_WorkspaceTransfers.ts";
import { makeWorkspaceTaskAccess } from "../workspace-access/WorkspaceTaskAccess.ts";
import type { Binding, Grant } from "../workspace-access/WorkspaceTaskAccess.types.ts";

const caller = { backendId: "backend", threadId: "thread" };
export function open<T>(
  filename: string,
  run: (sql: SqlClient.SqlClient, access: ReturnType<typeof makeWorkspaceTaskAccess>) => Promise<T>,
) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys=ON`;
      return yield* Effect.promise(() => run(sql, makeWorkspaceTaskAccess(sql)));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename }))),
  );
}
export const initialize = Effect.fn("WorkspaceCopyTest.initialize")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY,deleted_at TEXT)`;
  yield* sql`INSERT INTO projection_threads VALUES ('thread',NULL)`;
  yield* tasks.pipe(Effect.provideService(SqlClient.SqlClient, sql));
  yield* transfers.pipe(Effect.provideService(SqlClient.SqlClient, sql));
  yield* tickets.pipe(Effect.provideService(SqlClient.SqlClient, sql));
});

export async function setup(
  sql: SqlClient.SqlClient,
  access: ReturnType<typeof makeWorkspaceTaskAccess>,
  allowed: readonly Grant[],
) {
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* initialize(sql);
      const turn = { sessionEpoch: "epoch", turnId: "turn" };
      const task = yield* access.admit({
        kind: "new",
        ...caller,
        ...turn,
        grants: allowed,
        origin: {
          threadId: "thread",
          commandId: "command",
          messageId: "message",
          sourceSequence: 1,
          turnSequence: 2,
        },
      });
      const binding: Binding = {
        ...caller,
        ...turn,
        taskId: task.taskId,
        revision: task.revision,
        handle: task.handle!,
        nativeThreadId: "native",
        nativeTurnId: "first",
      };
      yield* access.bind(binding);
      return binding;
    }),
  );
}
