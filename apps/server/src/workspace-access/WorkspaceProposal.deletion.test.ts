import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import migrate from "../persistence/Migrations/200_WorkspaceTaskAccess.ts";
import { stageWorkspaceProposal, workspaceProposals } from "./WorkspaceProposal.ts";
import { makeWorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { withWorkspaceAccessEvents } from "./WorkspaceAccessView.events.ts";

function grant(n: number) {
  return {
    operation: "propose",
    destination: WorkspaceDestination.make({
      owner: {
        backendId: "backend",
        executionTargetId: "local",
        hostIdentity: "host",
        accountIdentity: "account",
        platform: "linux",
        bindingRevision: 1,
      },
      id: WorkspaceDestination.fields.id.make(`destination-${n}`),
      revision: 1,
      scope: "file",
      canonicalRoot: "/fixture",
      rootIdentity: "root",
      suffix: [`file-${n}`],
      leafIdentity: `leaf-${n}`,
    }),
  };
}
for (const mode of ["soft", "hard"]) {
  it.effect(`reclaims previews and cancels live operations after committed ${mode} deletion`, () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys=ON`;
      yield* sql`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY,deleted_at TEXT)`;
      yield* migrate;
      const access = withWorkspaceAccessEvents(makeWorkspaceTaskAccess(sql));
      const create = Effect.fn("fixture.create")(function* (index: number) {
        const threadId = `thread-${index}`;
        yield* sql`INSERT INTO projection_threads VALUES (${threadId},NULL)`;
        const grants = Array.from({ length: 16 }, (_, n) => grant(n));
        const turn = { turnId: "turn", sessionEpoch: "epoch" };
        const task = yield* access.admit({
          kind: "new",
          backendId: "backend",
          threadId,
          ...turn,
          origin: {
            threadId,
            commandId: "command",
            messageId: "message",
            sourceSequence: 1,
            turnSequence: 2,
          },
          grants,
        });
        const binding = {
          ...task,
          ...turn,
          nativeThreadId: "native",
          nativeTurnId: "native-turn",
          handle: task.handle!,
        };
        yield* access.bind(binding);
        const invocation = {
          ...binding,
          grant: grants[0]!,
          invocationId: "invocation",
          digest: "digest",
        };
        yield* access.reserve(invocation);
        const signal = yield* access.dispatch(invocation);
        const stage = (n: number) =>
          stageWorkspaceProposal(
            access,
            task,
            grants[n]!,
            "version",
            Buffer.from("private"),
            "proposal",
          );
        return { task, signal, stage };
      });
      const fixtures = yield* Effect.forEach([0, 1, 2, 3, 4], create);
      for (const f of fixtures.slice(0, 4))
        for (let n = 0; n < 16; n++) expect(f.stage(n)).toBe(true);
      const removed = fixtures[0]!,
        unrelated = fixtures[1]!,
        fresh = fixtures[4]!;
      expect(fresh.stage(0)).toBe("capacity");
      const remove =
        mode === "soft"
          ? sql`UPDATE projection_threads SET deleted_at='now' WHERE thread_id=${removed.task.threadId}`
          : sql`DELETE FROM projection_threads WHERE thread_id=${removed.task.threadId}`;
      yield* Effect.flip(sql.withTransaction(remove.pipe(Effect.andThen(Effect.fail("rollback")))));
      yield* access.reconcileDeleted();
      expect(removed.signal.aborted).toBe(false);
      expect(workspaceProposals(access, removed.task)).toHaveLength(16);
      yield* remove;
      yield* access.reconcileDeleted();
      expect(removed.signal.aborted).toBe(true);
      expect(workspaceProposals(access, removed.task)).toEqual([]);
      expect(unrelated.signal.aborted).toBe(false);
      expect(workspaceProposals(access, unrelated.task)).toHaveLength(16);
      expect(fresh.stage(0)).toBe(true);
      yield* access.reconcileDeleted();
      expect(workspaceProposals(access, fresh.task)).toHaveLength(1);
    }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
  );
}
