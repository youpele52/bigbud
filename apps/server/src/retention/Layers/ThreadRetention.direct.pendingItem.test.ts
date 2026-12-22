import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { ThreadRetentionRepositoryLive } from "../../persistence/Layers/ThreadRetentionRepository.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ThreadRetentionRepository } from "../../persistence/Services/ThreadRetentionRepository.ts";
import { runDirectThreadRetentionCoordinated } from "./ThreadRetention.direct.ts";

const oldAt = "2026-01-01T00:00:00.000Z";
const cutoffAt = "2026-02-01T00:00:00.000Z";
const runId = "pending-item-run";

it.effect(
  "neither dispatches nor waits for an earlier stuck item, and still deletes new ones",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const repository = yield* ThreadRetentionRepository;
      yield* sql`INSERT INTO projection_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES ('p', 'P', '/p', '[]', ${oldAt}, ${oldAt})`;
      for (const id of ["a-stuck", "b-new"]) {
        yield* sql`INSERT INTO projection_threads
        (thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode,
          created_at, updated_at)
        VALUES (${id}, 'p', 'T', '{"provider":"codex","model":"test"}', 'full-access', 'default',
          ${oldAt}, ${oldAt})`;
      }
      const now = Date.parse("2026-03-01T00:00:00.000Z");
      const claim = (threadId: ThreadId, expectedLastActivityAt: string) =>
        repository.recheckAndClaimItem({
          runId,
          threadId,
          expectedLastActivityAt,
          cutoffAt,
          claimedAt: new Date(now).toISOString(),
        });
      const dispatched: Array<string> = [];
      let stuckReads = 0;
      const pass = (yieldAfterSelection: boolean) =>
        Effect.gen(function* () {
          return yield* runDirectThreadRetentionCoordinated({
            run: Option.getOrThrow(yield* repository.getRun(runId)),
            repository: {
              ...repository,
              readCleanupState: (commandId: string) => {
                if (!commandId.endsWith("a-stuck")) return Effect.succeed("completed" as const);
                stuckReads += 1;
                return Effect.succeed("pending" as const);
              },
            },
            orchestration: {
              dispatch: (command: { threadId: ThreadId; expectedLastActivityAt: string }) =>
                Effect.gen(function* () {
                  dispatched.push(command.threadId);
                  yield* claim(command.threadId, command.expectedLastActivityAt);
                  return { sequence: dispatched.length };
                }),
              getReadModel: () => Effect.succeed({ threads: [] } as never),
              streamDomainEvents: Stream.empty,
            } as never,
            now: () => now,
            // Under the test clock any wait for the stuck item would never end.
            settleTimeoutMs: 120_000,
            onSelectionPagePersisted: () => Effect.succeed(yieldAfterSelection),
          });
        });
      yield* repository.createOrGetActiveRun({
        runId,
        trigger: "manual",
        policy: "7-days",
        selectionMode: "per-thread",
        ageCriterion: "created",
        cutoffAt,
        createdAt: new Date(now).toISOString(),
      });
      yield* repository.claimNextQueuedRun(new Date(now).toISOString());
      assert.equal((yield* pass(true)).kind, "yielded");
      const stuck = (yield* repository.listRunItems(runId)).find((i) => i.threadId === "a-stuck")!;
      yield* claim(stuck.threadId, stuck.expectedLastActivityAt);

      assert.equal((yield* pass(false)).kind, "yielded");
      assert.deepEqual(dispatched, ["b-new"]);
      assert.equal(stuckReads, 1);
      const statuses = (yield* repository.listRunItems(runId)).map((i) => [i.threadId, i.status]);
      assert.sameDeepMembers(statuses, [
        ["a-stuck", "deletion_requested"],
        ["b-new", "completed"],
      ]);
      const run = Option.getOrThrow(yield* repository.getRun(runId));
      assert.equal(run.status, "deferred");
      assert.equal(run.lastErrorCode, "cleanup_pending");
    }).pipe(
      Effect.provide(
        ThreadRetentionRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
      ),
    ),
);
