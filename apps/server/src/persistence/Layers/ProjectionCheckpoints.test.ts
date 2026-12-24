import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import { ProjectionCheckpointRepository } from "../Services/ProjectionCheckpoints.ts";
import { ProjectionCheckpointRepositoryLive } from "./ProjectionCheckpoints.ts";
import { insertProjectionThreadParent } from "./ProjectionThread.test.helpers.ts";

const threadId = ThreadId.make("checkpoint-before-turn-end");
const at = "2026-12-24T00:00:00.000Z";

it.effect("reads a checkpoint recorded before its turn has completed", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    yield* insertProjectionThreadParent({ sql, threadId });
    yield* sql`INSERT INTO projection_turns
      (thread_id, turn_id, state, requested_at, completed_at, checkpoint_completed_at,
       checkpoint_turn_count, checkpoint_ref, checkpoint_status, checkpoint_files_json)
      VALUES (${threadId}, 'turn', 'running', ${at}, NULL, ${at}, 1, 'ref', 'error', '[]')`;
    const checkpoints = yield* ProjectionCheckpointRepository;
    const row = yield* checkpoints.getByThreadAndTurnCount({ threadId, checkpointTurnCount: 1 });
    assert.strictEqual(Option.getOrThrow(row).completedAt, at);
    const rows = yield* checkpoints.listByThreadId({ threadId });
    assert.deepStrictEqual(
      rows.map((entry) => entry.completedAt),
      [at],
    );
  }).pipe(
    Effect.provide(
      ProjectionCheckpointRepositoryLive.pipe(Layer.provideMerge(NodeSqliteClient.layerMemory())),
    ),
  ),
);
