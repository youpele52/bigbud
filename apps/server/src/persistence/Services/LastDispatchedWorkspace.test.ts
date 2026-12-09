import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import { SqlitePersistenceMemory } from "../Layers/Sqlite.ts";
import Migration0194 from "../Migrations/194_NextTurnWorkspace.ts";
import { makeLastDispatchedWorkspaceRepository } from "./LastDispatchedWorkspace.ts";

it.layer(SqlitePersistenceMemory)("last dispatched workspace persistence", (test) => {
  test.effect("survives repository recreation after a successful dispatch", () =>
    Effect.gen(function* () {
      yield* Migration0194;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.makeUnsafe("workspace-persistence-thread");
      const workspace: NextTurnWorkspace = {
        cwd: "/repo/worktrees/feature",
        name: "feature",
        branch: "feature",
        repository: "/repo/.git",
        identity: "1:2",
        executionTargetId: "local",
      };
      const firstRepository = makeLastDispatchedWorkspaceRepository(sql);
      expect(yield* firstRepository.get(threadId)).toBeNull();
      yield* firstRepository.record({
        threadId,
        messageId: MessageId.makeUnsafe("dispatched-message"),
        workspace,
        dispatchedAt: "2026-12-08T12:00:00.000Z",
      });

      const afterRestart = makeLastDispatchedWorkspaceRepository(sql);
      expect(yield* afterRestart.get(threadId)).toEqual(workspace);
    }),
  );
});
